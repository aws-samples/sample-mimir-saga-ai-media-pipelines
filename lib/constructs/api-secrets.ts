import * as cdk from 'aws-cdk-lib';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import { Construct } from 'constructs';
import { valueLessSecret } from './value-less-secret';

// Existing Secrets Manager secrets for the Mimir API key, Saga API key and Saga
// API URL (context mimirApiKeySecretArn, sagaApiKeySecretArn,
// sagaApiUrlSecretArn; parameters.json MimirApiKeySecretArn, ...). When one is
// set the stacks import that secret instead of creating one, and deploy.sh
// writes no value into it (scripts/sync-api-key-secrets.js). secretsKmsKeyArns
// lists the customer managed keys those secrets are encrypted with: every role
// that reads one of them also gets kms:Decrypt on these keys, through Secrets
// Manager only. Same as Terraform's mimir_api_key_secret_arn,
// saga_api_key_secret_arn, saga_api_url_secret_arn and kms_key_arns.

export type ExistingSecretSetting = 'mimirApiKeySecretArn' | 'sagaApiKeySecretArn' | 'sagaApiUrlSecretArn';
export const EXISTING_SECRET_SETTINGS: ExistingSecretSetting[] = ['mimirApiKeySecretArn', 'sagaApiKeySecretArn', 'sagaApiUrlSecretArn'];

const SECRET_ARN_RE = /^arn:aws[a-z-]*:secretsmanager:[a-z0-9-]+:\d{12}:secret:.+$/;
const KMS_KEY_ARN_RE = /^arn:aws[a-z-]*:kms:[a-z0-9-]+:\d{12}:key\/.+$/;

/** The existing secret ARN given for `setting`, trimmed; '' when unset. Throws on a malformed ARN. */
export function existingSecretArn(scope: Construct, setting: ExistingSecretSetting): string {
  const value = String(scope.node.tryGetContext(setting) ?? '').trim();
  if (value && !SECRET_ARN_RE.test(value)) {
    const key = setting.charAt(0).toUpperCase() + setting.slice(1);
    throw new Error(`${key} must be a Secrets Manager secret ARN (arn:<partition>:secretsmanager:<region>:<account>:secret:<name>-<suffix>), got ${JSON.stringify(value)}`);
  }
  return value;
}

/** True when any of the three existing secret ARNs is set. */
export function anyExistingSecret(scope: Construct): boolean {
  return EXISTING_SECRET_SETTINGS.some((s) => existingSecretArn(scope, s) !== '');
}

/** The secretsKmsKeyArns context value as a list (comma-separated); [] when unset. */
export function secretsKmsKeyArns(scope: Construct): string[] {
  const keys = String(scope.node.tryGetContext('secretsKmsKeyArns') ?? '')
    .split(',').map((k) => k.trim()).filter((k) => k !== '');
  for (const k of keys) {
    if (!KMS_KEY_ARN_RE.test(k)) {
      throw new Error(`SecretsKmsKeyArns must hold KMS key ARNs (arn:<partition>:kms:<region>:<account>:key/<key id>), got ${JSON.stringify(k)}`);
    }
  }
  return [...new Set(keys)];
}

// Secrets that are not this app's: reads of them also get kms:Decrypt.
const EXTERNAL = new WeakSet<secretsmanager.ISecret>();

/** Marks a secret imported by other means (e.g. from SSM) as an existing customer secret. */
export function markExistingSecret(secret: secretsmanager.ISecret): secretsmanager.ISecret {
  EXTERNAL.add(secret);
  return secret;
}

/**
 * The existing secret named by `setting` when it is set, else a new value-less
 * secret with construct id `id` (lib/constructs/value-less-secret.ts).
 */
export function apiSecret(scope: Construct, id: string, description: string, setting: ExistingSecretSetting): secretsmanager.ISecret {
  const arn = existingSecretArn(scope, setting);
  if (!arn) return valueLessSecret(scope, id, description);
  return markExistingSecret(secretsmanager.Secret.fromSecretCompleteArn(scope, id, arn));
}

/** kms:Decrypt on secretsKmsKeyArns through Secrets Manager only, or undefined when none are set. */
export function existingSecretKmsStatement(scope: Construct): iam.PolicyStatement | undefined {
  const keys = secretsKmsKeyArns(scope);
  if (keys.length === 0) return undefined;
  const stack = cdk.Stack.of(scope);
  return new iam.PolicyStatement({
    actions: ['kms:Decrypt'],
    resources: keys,
    conditions: { StringEquals: { 'kms:ViaService': `secretsmanager.${stack.region}.${stack.urlSuffix}` } },
  });
}

/** secret.grantRead(grantee), plus kms:Decrypt on secretsKmsKeyArns when the secret is an existing one. */
export function grantSecretRead(secret: secretsmanager.ISecret, grantee: iam.IGrantable): void {
  secret.grantRead(grantee);
  if (!EXTERNAL.has(secret)) return;
  const kms = existingSecretKmsStatement(secret.stack);
  if (kms) grantee.grantPrincipal.addToPrincipalPolicy(kms);
}
