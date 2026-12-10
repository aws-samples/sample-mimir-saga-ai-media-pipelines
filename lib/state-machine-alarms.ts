import * as cdk from 'aws-cdk-lib';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as cloudwatchActions from 'aws-cdk-lib/aws-cloudwatch-actions';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as sns from 'aws-cdk-lib/aws-sns';
import * as stepfunctions from 'aws-cdk-lib/aws-stepfunctions';
import { NagSuppressions } from 'cdk-nag';
import { Construct } from 'constructs';

// Failure alarms for the state machines. Terraform creates the same alarms and
// topic in terraform/modules/pipeline/observability.tf.

/** Topic name: `<prefix>-state-machine-alarms`. */
export function alarmTopicName(resourcePrefix: string): string {
  return `${resourcePrefix}-state-machine-alarms`;
}

/** The alarmTopicArn context value, trimmed; '' when unset. */
export function alarmTopicArnSetting(scope: Construct): string {
  return String(scope.node.tryGetContext('alarmTopicArn') ?? '').trim();
}

/**
 * The topic the alarms notify: the existing topic named by the alarmTopicArn
 * context value, or else (in the stack that creates it) a new topic with no
 * subscriptions. Subscribe to it yourself (email, chat, paging).
 */
export function createAlarmTopic(scope: Construct, resourcePrefix: string): sns.ITopic {
  const existing = alarmTopicArnSetting(scope);
  if (existing) {
    if (!/^arn:aws[a-z-]*:sns:[a-z0-9-]+:\d{12}:[A-Za-z0-9_-]{1,256}$/.test(existing)) {
      throw new Error(`alarmTopicArn must be an SNS topic ARN, got: ${existing}`);
    }
    return sns.Topic.fromTopicArn(scope, 'StateMachineAlarmTopic', existing);
  }
  const topic = new sns.Topic(scope, 'StateMachineAlarmTopic', {
    topicName: alarmTopicName(resourcePrefix),
    displayName: 'Step Functions run failures',
    enforceSSL: true,
  });
  // CloudWatch publishes as a service principal, which the SSL-only topic
  // policy (a lone Deny) would otherwise give no Allow. Only this account's alarms.
  const stack = cdk.Stack.of(scope);
  topic.addToResourcePolicy(new iam.PolicyStatement({
    sid: 'AllowCloudWatchAlarms',
    principals: [new iam.ServicePrincipal('cloudwatch.amazonaws.com')],
    actions: ['sns:Publish'],
    resources: [topic.topicArn],
    conditions: {
      StringEquals: { 'aws:SourceAccount': stack.account },
      ArnLike: { 'aws:SourceArn': `arn:${stack.partition}:cloudwatch:${stack.region}:${stack.account}:alarm:*` },
    },
  }));
  NagSuppressions.addResourceSuppressions(topic, [{
    id: 'AwsSolutions-SNS2',
    reason: 'Carries only CloudWatch alarm state changes (alarm name, state, metric), no customer data. CloudWatch alarms cannot publish to a topic encrypted with the AWS managed key alias/aws/sns, and a customer managed key would add a monthly cost to every deployment of the sample.',
  }]);
  return topic;
}

/** The topic in another stack of the same app, by its ARN (setting or the created topic's name). */
export function importAlarmTopic(scope: Construct, resourcePrefix: string): sns.ITopic {
  const existing = alarmTopicArnSetting(scope);
  const stack = cdk.Stack.of(scope);
  const arn = existing || `arn:${stack.partition}:sns:${stack.region}:${stack.account}:${alarmTopicName(resourcePrefix)}`;
  return sns.Topic.fromTopicArn(scope, 'StateMachineAlarmTopic', arn);
}

/**
 * One alarm per state machine, `<prefix>-<key>-executions-failed`: ALARM when
 * ExecutionsFailed + ExecutionsTimedOut > 0 in a 5-minute period, OK again
 * after a period with none. Both transitions notify the topic.
 */
export function addStateMachineFailureAlarm(
  scope: Construct,
  id: string,
  resourcePrefix: string,
  key: string,
  stateMachine: stepfunctions.IStateMachine,
  topic: sns.ITopic,
): cloudwatch.Alarm {
  const period = cdk.Duration.minutes(5);
  const name = `${resourcePrefix}-${key}`;
  const alarm = new cloudwatch.Alarm(scope, id, {
    alarmName: `${name}-executions-failed`,
    alarmDescription: `Step Functions ${name} had failed or timed-out executions.`,
    metric: new cloudwatch.MathExpression({
      expression: 'FILL(failed, 0) + FILL(timedOut, 0)',
      label: 'Failed or timed-out executions',
      period,
      usingMetrics: {
        failed: stateMachine.metricFailed({ period, statistic: 'Sum' }),
        timedOut: stateMachine.metricTimedOut({ period, statistic: 'Sum' }),
      },
    }),
    threshold: 0,
    comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
    evaluationPeriods: 1,
    datapointsToAlarm: 1,
    treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
  });
  const action = new cloudwatchActions.SnsAction(topic);
  alarm.addAlarmAction(action);
  alarm.addOkAction(action);
  return alarm;
}
