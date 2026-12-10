import * as cdk from 'aws-cdk-lib';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as stepfunctions from 'aws-cdk-lib/aws-stepfunctions';
import * as stepfunctionsTasks from 'aws-cdk-lib/aws-stepfunctions-tasks';
import * as events from 'aws-cdk-lib/aws-events';
import * as targets from 'aws-cdk-lib/aws-events-targets';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as ssm from 'aws-cdk-lib/aws-ssm';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import { Construct } from 'constructs';
import { mimirApiBase as resolveMimirApiBase } from './mimir-api-base';
import { apiSecret, existingSecretArn, grantSecretRead, markExistingSecret } from './constructs/api-secrets';
import { stateMachineDefinition } from './state-machine-definition';
import { addStateMachineFailureAlarm, importAlarmTopic } from './state-machine-alarms';
import { ssmRoot } from './naming';


export interface SagaFeedsStackProps extends cdk.StackProps {
  // Product display name, e.g. "Mimir Saga AI"
  productName: string;
  // Product acronym used to prefix resource names, e.g. "MSAI"
  acronym: string;
}

export class SagaFeedsStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: SagaFeedsStackProps) {
    super(scope, id, props);

    // Resource naming prefix derived from the product acronym (e.g. "msai")
    const resourcePrefix = props.acronym.toLowerCase();
    // Same Mimir API base URL as the CoreStack functions (lib/mimir-api-base.ts).
    const mimirApiBase = resolveMimirApiBase(this.node.tryGetContext('mimirInstance'), process.env.MIMIR_API_BASE);

    // Table name prefixed to avoid collisions in shared accounts
    const sagaFeedItemsTableName = `${resourcePrefix}-saga-feed-items`;

    // Saga secrets. Their values are NOT in this template: deploy.sh writes them
    // from parameters.json after deploying this stack (scripts/sync-api-key-secrets.js).
    // SagaApiKeySecretArn / SagaApiUrlSecretArn replace this pair with the
    // existing secrets, as they do in the CoreStack.
    const sagaApiKeySecret = apiSecret(this, 'SagaApiKey', 'API key for calling Saga API', 'sagaApiKeySecretArn');
    const sagaApiUrlSecret = apiSecret(this, 'SagaApiUrl', 'Base URL for Saga API', 'sagaApiUrlSecretArn');

    // Import Mimir API key secret from InfrastructureStack via Parameter Store
    const mimirApiKeySecretArn = ssm.StringParameter.valueForStringParameter(
      this,
      `${ssmRoot(this)}/infrastructure/mimir-api-key-arn`
    );

    const mimirApiKeySecret = secretsmanager.Secret.fromSecretCompleteArn(
      this,
      'MimirApiKey',
      mimirApiKeySecretArn
    );
    // An existing Mimir key secret (MimirApiKeySecretArn): its readers also need kms:Decrypt.
    if (existingSecretArn(this, 'mimirApiKeySecretArn')) markExistingSecret(mimirApiKeySecret);

    // S3 Buckets - separate buckets for ABC and FOX
    const abcSourceBucket = new s3.Bucket(this, 'AbcFeedsSourceBucket', {
      bucketName: `${resourcePrefix}-saga-feeds-abc-source-${this.account}-${this.region}`,
      eventBridgeEnabled: true,
      enforceSSL: true,
    });

    const foxSourceBucket = new s3.Bucket(this, 'FoxFeedsSourceBucket', {
      bucketName: `${resourcePrefix}-saga-feeds-fox-source-${this.account}-${this.region}`,
      eventBridgeEnabled: true,
      enforceSSL: true,
    });

    const destinationBucket = new s3.Bucket(this, 'FeedsDestinationBucket', {
      bucketName: `${resourcePrefix}-saga-feeds-processed-${this.account}-${this.region}`,
      enforceSSL: true,
    });

    const moveFileToProcessedLambda = new lambda.Function(this, 'MoveFileToProcessedLambda', {
      functionName: `${resourcePrefix}-move-file-to-processed`,
      runtime: lambda.Runtime.NODEJS_24_X,
      handler: 'index.handler',
      code: lambda.Code.fromAsset('lambda/move-file-to-processed'),
      timeout: cdk.Duration.minutes(2),
      environment: {
        DESTINATION_BUCKET: destinationBucket.bucketName
      }
    });

    // Lambda Functions
    const parseXmlFeedDataLambda = new lambda.Function(this, 'ParseXmlFeedDataLambda', {
      functionName: `${resourcePrefix}-parse-xml-feeddata`,
      runtime: lambda.Runtime.NODEJS_24_X,
      handler: 'index.handler',
      code: lambda.Code.fromAsset('lambda/parse-xml-feeddata'),
      timeout: cdk.Duration.minutes(2),
      environment: {
        DESTINATION_BUCKET: destinationBucket.bucketName
      }
    });

    // AgentCore Lambda Functions
    // AgentCore parameters written by MSAI-AgentCoreStack, read at runtime.
    const xmlProcessorRuntimeArnParameter = `${ssmRoot(this)}/agentcore/xml_processor_agent/runtime-arn`;
    const sharedMemoryIdParameter = `${ssmRoot(this)}/agentcore/shared/memory-id`;

    const getAgentcoreParametersLambda = new lambda.Function(this, 'GetAgentcoreParametersLambda', {
      functionName: `${resourcePrefix}-get-agentcore-parameters`,
      runtime: lambda.Runtime.NODEJS_24_X,
      handler: 'index.handler',
      code: lambda.Code.fromAsset('lambda/get-agentcore-parameters'),
      timeout: cdk.Duration.seconds(30),
      environment: {
        LOG_LEVEL: 'INFO',
        XML_PROCESSOR_RUNTIME_ARN_PARAMETER: xmlProcessorRuntimeArnParameter,
        SHARED_MEMORY_ID_PARAMETER: sharedMemoryIdParameter,
      }
    });

    const invokeXmlProcessorAgentLambda = new lambda.Function(this, 'InvokeXmlProcessorAgentLambda', {
      functionName: `${resourcePrefix}-invoke-xml-processor-agent`,
      runtime: lambda.Runtime.PYTHON_3_14,
      handler: 'index.lambda_handler',
      code: lambda.Code.fromAsset('lambda/invoke-xml-processor-agent'),
      timeout: cdk.Duration.minutes(2),
      environment: {
        LOG_LEVEL: 'INFO',
        XML_PROCESSOR_RUNTIME_ARN_PARAMETER: xmlProcessorRuntimeArnParameter,
        SHARED_MEMORY_ID_PARAMETER: sharedMemoryIdParameter,
      }
    });

    // Import the mimir-asset-handler lambda
    const mimirAssetHandlerLambda = new lambda.Function(this, 'MimirAssetHandlerLambda', {
      functionName: `${resourcePrefix}-mimir-asset-handler`,
      runtime: lambda.Runtime.NODEJS_24_X,
      handler: 'index.handler',
      code: lambda.Code.fromAsset('lambda/mimir-asset-handler'),
      timeout: cdk.Duration.minutes(5),
      memorySize: 1024,
      environment: {
        OUTPUT_BUCKET_NAME: destinationBucket.bucketName,
        MIMIR_API_KEY_SECRET_ARN: mimirApiKeySecret.secretArn,
        MIMIR_API_BASE: mimirApiBase,
        // Optional JSON map of content provider -> Mimir visibility group id.
        // When empty, created items use the tenant's default visibility.
        VISIBILITY_GROUP_MAP: this.node.tryGetContext('visibilityGroupMap') || ''
      }
    });

    const mimirDetailsHandlerLambda = new lambda.Function(this, 'MimirDetailsHandlerLambda', {
      functionName: `${resourcePrefix}-mimir-details-handler`,
      runtime: lambda.Runtime.NODEJS_24_X,
      handler: 'index.handler',
      code: lambda.Code.fromAsset('lambda/mimir-details-handler'),
      timeout: cdk.Duration.seconds(30),
      environment: {
        MIMIR_API_KEY_SECRET_ARN: mimirApiKeySecret.secretArn,
        MIMIR_API_BASE: mimirApiBase,
      }
    });

    const updateMimirTitleLambda = new lambda.Function(this, 'UpdateMimirTitleLambda', {
      functionName: `${resourcePrefix}-update-mimir-title`,
      runtime: lambda.Runtime.NODEJS_24_X,
      handler: 'index.handler',
      code: lambda.Code.fromAsset('lambda/update-mimir-title'),
      timeout: cdk.Duration.seconds(30),
      environment: {
        MIMIR_API_KEY_SECRET_ARN: mimirApiKeySecret.secretArn,
        MIMIR_API_BASE: mimirApiBase,
      }
    });

    const sagaFeedLambda = new lambda.Function(this, 'SagaFeedLambda', {
      functionName: `${resourcePrefix}-saga-feed-handler`,
      runtime: lambda.Runtime.NODEJS_24_X,
      handler: 'index.handler',
      code: lambda.Code.fromAsset('lambda/saga-feed-handler'),
      timeout: cdk.Duration.minutes(2),
      environment: {
        SAGA_API_KEY_SECRET_ARN: sagaApiKeySecret.secretArn,
        SAGA_API_URL_SECRET_ARN: sagaApiUrlSecret.secretArn
      }
    });

    // Permissions
    abcSourceBucket.grantRead(parseXmlFeedDataLambda);
    foxSourceBucket.grantRead(parseXmlFeedDataLambda);
    abcSourceBucket.grantRead(invokeXmlProcessorAgentLambda);
    foxSourceBucket.grantRead(invokeXmlProcessorAgentLambda);
    abcSourceBucket.grantRead(moveFileToProcessedLambda);
    foxSourceBucket.grantRead(moveFileToProcessedLambda);
    abcSourceBucket.grantDelete(moveFileToProcessedLambda);
    foxSourceBucket.grantDelete(moveFileToProcessedLambda);
    destinationBucket.grantRead(parseXmlFeedDataLambda);
    destinationBucket.grantRead(invokeXmlProcessorAgentLambda);
    destinationBucket.grantRead(sagaFeedLambda);
    destinationBucket.grantReadWrite(mimirAssetHandlerLambda);
    destinationBucket.grantWrite(moveFileToProcessedLambda);
    grantSecretRead(mimirApiKeySecret, mimirAssetHandlerLambda);
    grantSecretRead(mimirApiKeySecret, mimirDetailsHandlerLambda);
    grantSecretRead(mimirApiKeySecret, updateMimirTitleLambda);
    grantSecretRead(sagaApiKeySecret, sagaFeedLambda);
    grantSecretRead(sagaApiUrlSecret, sagaFeedLambda);

    // Grant SSM Parameter Store read access for AgentCore parameters
    getAgentcoreParametersLambda.addToRolePolicy(new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      actions: ['ssm:GetParameter'],
      resources: [
        `arn:aws:ssm:${this.region}:${this.account}:parameter${sharedMemoryIdParameter}`,
        `arn:aws:ssm:${this.region}:${this.account}:parameter${xmlProcessorRuntimeArnParameter}`
      ]
    }));

    invokeXmlProcessorAgentLambda.addToRolePolicy(new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      actions: [
        'bedrock-agentcore:InvokeAgentRuntime',
        'states:SendTaskSuccess',
        'states:SendTaskFailure',
      ],
      resources: ['*']
    }));
    invokeXmlProcessorAgentLambda.addToRolePolicy(new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      actions: ['ssm:GetParameter'],
      resources: [
        `arn:aws:ssm:${this.region}:${this.account}:parameter${sharedMemoryIdParameter}`,
        `arn:aws:ssm:${this.region}:${this.account}:parameter${xmlProcessorRuntimeArnParameter}`
      ]
    }));

    // Step Functions Tasks
    const moveFileToProcessedTask = new stepfunctionsTasks.LambdaInvoke(this, 'MoveFileToProcessedBucket', {
      lambdaFunction: moveFileToProcessedLambda,
      resultPath: '$.moveResult'
    });

    const parseXmlFeedDataTask = new stepfunctionsTasks.LambdaInvoke(this, 'ParseXmlFeedData', {
      lambdaFunction: parseXmlFeedDataLambda,
      payload: stepfunctions.TaskInput.fromObject({
        'processedFile.$': '$.moveResult.Payload.processedFile',
        'originalEvent.$': '$'
      }),
      outputPath: '$.Payload'
    });

    const getAgentcoreParametersTask = new stepfunctionsTasks.LambdaInvoke(this, 'GetAgentcoreParametersTask', {
      lambdaFunction: getAgentcoreParametersLambda,
      outputPath: '$.Payload'
    });

    const invokeXmlProcessorAgentTask = new stepfunctionsTasks.LambdaInvoke(this, 'InvokeXmlProcessorAgent', {
      lambdaFunction: invokeXmlProcessorAgentLambda,
      integrationPattern: stepfunctions.IntegrationPattern.WAIT_FOR_TASK_TOKEN,
      payload: stepfunctions.TaskInput.fromObject({
        'TaskToken': stepfunctions.JsonPath.taskToken,
        'feedData.$': '$.feedData'  // Pass feedData from the state
      }),
      resultPath: '$.agentResult',  // Store agent result in agentResult field
      taskTimeout: stepfunctions.Timeout.duration(cdk.Duration.minutes(5))
    });

    const createSagaFeedTask = new stepfunctionsTasks.LambdaInvoke(this, 'CreateSagaFeed', {
      lambdaFunction: sagaFeedLambda,
      outputPath: '$.Payload'
    });

    const uploadToMimirTask = new stepfunctionsTasks.LambdaInvoke(this, 'UploadToMimir', {
      lambdaFunction: mimirAssetHandlerLambda,
      inputPath: '$',
      resultPath: '$.mimirUploadResult'
    });

    const getMimirDetailsTask = new stepfunctionsTasks.LambdaInvoke(this, 'GetMimirDetails', {
      lambdaFunction: mimirDetailsHandlerLambda,
      payload: stepfunctions.TaskInput.fromObject({
        'id.$': '$.mimirUploadResult.Payload.mimirItemId'
      }),
      resultPath: '$.mimirDetailsResult'
    });

    // Saga feeds ingestion state machine.
    // Definition: state-machines/saga-feeds-ingestion-state-machine.asl.json (shared with the Terraform module).
    const stateMachine = new stepfunctions.StateMachine(this, 'SagaFeedsIngestionStateMachine', {
      // Removed explicit name to allow CloudFormation to replace the resource
      definitionBody: stateMachineDefinition('saga-feeds-ingestion-state-machine'),
      definitionSubstitutions: {
        InvokeXmlProcessorAgentLambdaArn: invokeXmlProcessorAgentLambda.functionArn,
        MimirAssetHandlerLambdaArn: mimirAssetHandlerLambda.functionArn,
        MimirDetailsHandlerLambdaArn: mimirDetailsHandlerLambda.functionArn,
        MoveFileToProcessedLambdaArn: moveFileToProcessedLambda.functionArn,
        ParseXmlFeedDataLambdaArn: parseXmlFeedDataLambda.functionArn,
        SagaFeedItemsTableName: sagaFeedItemsTableName,
        SagaFeedLambdaArn: sagaFeedLambda.functionArn,
        UpdateMimirTitleLambdaArn: updateMimirTitleLambda.functionArn,
      },
      stateMachineType: stepfunctions.StateMachineType.STANDARD,
      timeout: cdk.Duration.minutes(15),
      tracingEnabled: true,
      logs: {
        destination: new logs.LogGroup(this, 'SagaFeedsIngestionLogs', { retention: logs.RetentionDays.ONE_MONTH }),
        level: stepfunctions.LogLevel.ALL
      }
    });

    // Grant Step Functions permissions to invoke Lambda functions
    moveFileToProcessedLambda.grantInvoke(stateMachine.role);
    parseXmlFeedDataLambda.grantInvoke(stateMachine.role);
    getAgentcoreParametersLambda.grantInvoke(stateMachine.role);
    invokeXmlProcessorAgentLambda.grantInvoke(stateMachine.role);
    mimirAssetHandlerLambda.grantInvoke(stateMachine.role);
    mimirDetailsHandlerLambda.grantInvoke(stateMachine.role);
    sagaFeedLambda.grantInvoke(stateMachine.role);
    updateMimirTitleLambda.grantInvoke(stateMachine.role);

    // Grant Step Functions permissions to access S3 buckets for copy/delete operations
    abcSourceBucket.grantRead(stateMachine.role);
    foxSourceBucket.grantRead(stateMachine.role);
    destinationBucket.grantReadWrite(stateMachine.role);
    
    // Grant DynamoDB permissions for SagaFeedItems table
    (stateMachine.role as iam.Role).addToPolicy(new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      actions: [
        'dynamodb:GetItem',
        'dynamodb:PutItem',
        'dynamodb:UpdateItem'
      ],
      resources: [`arn:aws:dynamodb:${this.region}:${this.account}:table/${sagaFeedItemsTableName}`]
    }));
    
    // Grant additional S3 permissions for the CallAwsService tasks
    (stateMachine.role as iam.Role).addToPolicy(new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      actions: [
        's3:GetObject',
        's3:DeleteObject',
        's3:PutObject',
        's3:CopyObject'
      ],
      resources: [
        `${abcSourceBucket.bucketArn}/*`,
        `${foxSourceBucket.bucketArn}/*`,
        `${destinationBucket.bucketArn}/*`
      ]
    }));

    // EventBridge Rules to trigger state machine for both XML and MP4 files
    const s3EventRule = new events.Rule(this, 'S3FeedsEventRule', {
      eventPattern: {
        source: ['aws.s3'],
        detailType: ['Object Created'],
        detail: {
          bucket: {
            name: [abcSourceBucket.bucketName, foxSourceBucket.bucketName]
          },
          object: {
            key: [
              { suffix: '.xml' },
              { suffix: '.mp4' }
            ]
          }
        }
      }
    });

    s3EventRule.addTarget(new targets.SfnStateMachine(stateMachine, {
      input: events.RuleTargetInput.fromEventPath('$')
    }));

    // Outputs
    new cdk.CfnOutput(this, 'SagaApiKeyArn', {
      value: sagaApiKeySecret.secretArn,
      description: 'ARN of the Saga API key secret'
    });

    new cdk.CfnOutput(this, 'SagaApiUrlArn', {
      value: sagaApiUrlSecret.secretArn,
      description: 'ARN of the Saga API URL secret'
    });

    new cdk.CfnOutput(this, 'AbcFeedsSourceBucketName', {
      value: abcSourceBucket.bucketName,
      description: 'Name of the ABC source S3 bucket for feeds'
    });

    new cdk.CfnOutput(this, 'FoxFeedsSourceBucketName', {
      value: foxSourceBucket.bucketName,
      description: 'Name of the FOX source S3 bucket for feeds'
    });

    new cdk.CfnOutput(this, 'FeedsStateMachineArn', {
      value: stateMachine.stateMachineArn,
      description: 'ARN of the feeds processing state machine'
    });

    // Failure alarm on the topic CoreStack creates (or alarmTopicArn).
    addStateMachineFailureAlarm(this, 'SagaFeedsIngestionFailedAlarm', resourcePrefix,
      'saga-feeds-ingestion-state-machine', stateMachine, importAlarmTopic(this, resourcePrefix));
  }
}
