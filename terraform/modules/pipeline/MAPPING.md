# CDK logical id -> Terraform address (pipeline module, stream C)

Generated from the credential-free `cdk synth` of `db5153b`. Keys follow the contract: a Lambda key is its FunctionName minus `msai-`; buckets are the CDK bucket name minus `msai-` and `-<account>-<region>`; secrets, log groups, APIs, authorizers and service roles are the kebab-case CDK construct id (SagaFeedsStack secrets get a `saga-feeds-` prefix because both stacks use the same construct ids); SSM parameters are the path without the leading `/`.

## Translated (stream C)

| Stack | CDK logical id | CloudFormation type | Terraform address |
|---|---|---|---|
| AgentCore | `MimirMcpServerRuntimeArnParameterE3A2B244` | AWS::SSM::Parameter | `aws_ssm_parameter.this["fonn-custom-actions/agentcore/mimir-mcp-server/runtime-arn"]` |
| AgentCore | `MultiAgentCoreAgent0AgentNameParameter6615142A` | AWS::SSM::Parameter | `aws_ssm_parameter.this["agentcore/xml_processor_agent/agent-name"]` |
| AgentCore | `MultiAgentCoreAgent0CodeBuildProjectParameter35F1AFE3` | AWS::SSM::Parameter | `aws_ssm_parameter.this["agentcore/xml_processor_agent/codebuild-project-name"]` |
| AgentCore | `MultiAgentCoreAgent0ECRRepositoryParameter4EC5BFD1` | AWS::SSM::Parameter | `aws_ssm_parameter.this["agentcore/xml_processor_agent/ecr-repository-uri"]` |
| AgentCore | `MultiAgentCoreAgent0MemoryExecutionRoleParameter8D9B0F7E` | AWS::SSM::Parameter | `aws_ssm_parameter.this["agentcore/xml_processor_agent/memory-execution-role-arn"]` |
| AgentCore | `MultiAgentCoreAgent0MemoryIdParameter6D462DDD` | AWS::SSM::Parameter | `aws_ssm_parameter.this["agentcore/xml_processor_agent/memory-id"]` |
| AgentCore | `MultiAgentCoreAgent0RuntimeArnParameterA0918E59` | AWS::SSM::Parameter | `aws_ssm_parameter.this["agentcore/xml_processor_agent/runtime-arn"]` |
| AgentCore | `MultiAgentCoreAgent1AgentNameParameter2CFACF02` | AWS::SSM::Parameter | `aws_ssm_parameter.this["agentcore/rough_cut_agent/agent-name"]` |
| AgentCore | `MultiAgentCoreAgent1CodeBuildProjectParameterFDD6F25F` | AWS::SSM::Parameter | `aws_ssm_parameter.this["agentcore/rough_cut_agent/codebuild-project-name"]` |
| AgentCore | `MultiAgentCoreAgent1ECRRepositoryParameter399626F0` | AWS::SSM::Parameter | `aws_ssm_parameter.this["agentcore/rough_cut_agent/ecr-repository-uri"]` |
| AgentCore | `MultiAgentCoreAgent1MemoryExecutionRoleParameterC3A16028` | AWS::SSM::Parameter | `aws_ssm_parameter.this["agentcore/rough_cut_agent/memory-execution-role-arn"]` |
| AgentCore | `MultiAgentCoreAgent1MemoryIdParameter8F8A471B` | AWS::SSM::Parameter | `aws_ssm_parameter.this["agentcore/rough_cut_agent/memory-id"]` |
| AgentCore | `MultiAgentCoreAgent1RuntimeArnParameter35D5FFC0` | AWS::SSM::Parameter | `aws_ssm_parameter.this["agentcore/rough_cut_agent/runtime-arn"]` |
| AgentCore | `MultiAgentCoreAgent2AgentNameParameter4DF9B4AC` | AWS::SSM::Parameter | `aws_ssm_parameter.this["agentcore/mimir_mcp_server/agent-name"]` |
| AgentCore | `MultiAgentCoreAgent2CodeBuildProjectParameterD4AD5831` | AWS::SSM::Parameter | `aws_ssm_parameter.this["agentcore/mimir_mcp_server/codebuild-project-name"]` |
| AgentCore | `MultiAgentCoreAgent2ECRRepositoryParameter43427C94` | AWS::SSM::Parameter | `aws_ssm_parameter.this["agentcore/mimir_mcp_server/ecr-repository-uri"]` |
| AgentCore | `MultiAgentCoreAgent2MemoryExecutionRoleParameter343D615E` | AWS::SSM::Parameter | `aws_ssm_parameter.this["agentcore/mimir_mcp_server/memory-execution-role-arn"]` |
| AgentCore | `MultiAgentCoreAgent2MemoryIdParameterC1191250` | AWS::SSM::Parameter | `aws_ssm_parameter.this["agentcore/mimir_mcp_server/memory-id"]` |
| AgentCore | `MultiAgentCoreAgent2RuntimeArnParameter722EC9F6` | AWS::SSM::Parameter | `aws_ssm_parameter.this["agentcore/mimir_mcp_server/runtime-arn"]` |
| AgentCore | `MultiAgentCoreSharedMemoryExecutionRoleParameter808C3365` | AWS::SSM::Parameter | `aws_ssm_parameter.this["agentcore/shared/memory-execution-role-arn"]` |
| AgentCore | `MultiAgentCoreSharedMemoryIdParameterCB47EE16` | AWS::SSM::Parameter | `aws_ssm_parameter.this["agentcore/shared/memory-id"]` |
| AgentCore | `RoughCutAgentRuntimeArnParameter8EA60677` | AWS::SSM::Parameter | `aws_ssm_parameter.this["fonn-custom-actions/agentcore/rough-cut-agent/runtime-arn"]` |
| Core | `ApiGatewayStepFunctionsRole5BD62D0B` | AWS::IAM::Role | `aws_iam_role.service["api-gateway-step-functions-role"]` |
| Core | `ChapterizeHandler8552A9ED` | AWS::Lambda::Function | `aws_lambda_function.this["chapterize-handler"]` |
| Core | `ChapterizeHandlerInvoketnlpEgfIKpZyEIAINyVhXFSIfV5EJ7IaMp0cNGOc7BF3161F` | AWS::Lambda::Permission | `aws_lambda_permission.this["chapterize-handler/states"]` |
| Core | `ChapterizeHandlerServiceRoleCC617E03` | AWS::IAM::Role | `aws_iam_role.lambda["chapterize-handler"]` |
| Core | `ChapterizeHandlerServiceRoleDefaultPolicy88279BD5` | AWS::IAM::Policy | `aws_iam_role_policy.lambda["chapterize-handler"]` |
| Core | `ChapterizeStateMachineLogsD178F04D` | AWS::Logs::LogGroup | `aws_cloudwatch_log_group.this["chapterize-state-machine-logs"]` |
| Core | `ClassifyCategoryHandler2E99F91B` | AWS::Lambda::Function | `aws_lambda_function.this["classify-category-handler"]` |
| Core | `ClassifyCategoryHandlerServiceRoleDefaultPolicy8BA68CD5` | AWS::IAM::Policy | `aws_iam_role_policy.lambda["classify-category-handler"]` |
| Core | `ClassifyCategoryHandlerServiceRoleEA9A095A` | AWS::IAM::Role | `aws_iam_role.lambda["classify-category-handler"]` |
| Core | `ClassifyClipHandler93CB80D5` | AWS::Lambda::Function | `aws_lambda_function.this["classify-clip-handler"]` |
| Core | `ClassifyClipHandlerServiceRole6AEA3C32` | AWS::IAM::Role | `aws_iam_role.lambda["classify-clip-handler"]` |
| Core | `ClassifyClipHandlerServiceRoleDefaultPolicy89E71D80` | AWS::IAM::Policy | `aws_iam_role_policy.lambda["classify-clip-handler"]` |
| Core | `EmbeddingApiGatewayRoleB9511CB1` | AWS::IAM::Role | `aws_iam_role.service["embedding-api-gateway-role"]` |
| Core | `EmbeddingStateMachineLogs4E7AE7AE` | AWS::Logs::LogGroup | `aws_cloudwatch_log_group.this["embedding-state-machine-logs"]` |
| Core | `EmbeddingStoreHandler922C3D86` | AWS::Lambda::Function | `aws_lambda_function.this["embedding-store-handler"]` |
| Core | `EmbeddingStoreHandlerServiceRole5374966F` | AWS::IAM::Role | `aws_iam_role.lambda["embedding-store-handler"]` |
| Core | `EmbeddingStoreHandlerServiceRoleDefaultPolicyAE363C39` | AWS::IAM::Policy | `aws_iam_role_policy.lambda["embedding-store-handler"]` |
| Core | `EmbeddingTriggerHandlerE6F507DC` | AWS::Lambda::Function | `aws_lambda_function.this["embedding-trigger-handler"]` |
| Core | `EmbeddingTriggerHandlerServiceRole2B67E77F` | AWS::IAM::Role | `aws_iam_role.lambda["embedding-trigger-handler"]` |
| Core | `EmbeddingTriggerHandlerServiceRoleDefaultPolicy9147A78B` | AWS::IAM::Policy | `aws_iam_role_policy.lambda["embedding-trigger-handler"]` |
| Core | `FfmpegLayer1A967C48` | AWS::Lambda::LayerVersion | `aws_lambda_layer_version.this["ffmpeg"]` |
| Core | `GraphicsOverlayHandlerAE891D05` | AWS::Lambda::Function | `aws_lambda_function.this["graphics-overlay-handler"]` |
| Core | `GraphicsOverlayHandlerServiceRoleAC336914` | AWS::IAM::Role | `aws_iam_role.lambda["graphics-overlay-handler"]` |
| Core | `GraphicsOverlayHandlerServiceRoleDefaultPolicyA6B2F1B8` | AWS::IAM::Policy | `aws_iam_role_policy.lambda["graphics-overlay-handler"]` |
| Core | `InvokeRoughCutAgentD97E9A7D` | AWS::Lambda::Function | `aws_lambda_function.this["invoke-rough-cut-agent"]` |
| Core | `InvokeRoughCutAgentServiceRoleCE8A9FEF` | AWS::IAM::Role | `aws_iam_role.lambda["invoke-rough-cut-agent"]` |
| Core | `InvokeRoughCutAgentServiceRoleDefaultPolicy7866FAF3` | AWS::IAM::Policy | `aws_iam_role_policy.lambda["invoke-rough-cut-agent"]` |
| Core | `ItemChangeWebhookApi7754BBCB` | AWS::ApiGateway::RestApi | `aws_api_gateway_rest_api.this["item-change-webhook-api"]` |
| Core | `ItemChangeWebhookApiAccount6AFD118C` | AWS::ApiGateway::Account | `aws_api_gateway_account.this[0]` |
| Core | `ItemChangeWebhookApiCloudWatchRoleA34E8671` | AWS::IAM::Role | `aws_iam_role.apigw_cloudwatch[0]` |
| Core | `ItemChangeWebhookApiDeployment2473219Db1813507cbfe3e8bb53fd3a30a966d1e` | AWS::ApiGateway::Deployment | `aws_api_gateway_deployment.this["item-change-webhook-api"]` |
| Core | `ItemChangeWebhookApiDeploymentStageprodAD79D9BD` | AWS::ApiGateway::Stage | `aws_api_gateway_stage.this["item-change-webhook-api"]` |
| Core | `ItemChangeWebhookApiwebhook02094897` | AWS::ApiGateway::Resource | `aws_api_gateway_resource.l1["item-change-webhook-api:/webhook"]` |
| Core | `ItemChangeWebhookApiwebhookitemchangeCF7A7AE6` | AWS::ApiGateway::Resource | `aws_api_gateway_resource.l2["item-change-webhook-api:/webhook/item-change"]` |
| Core | `ItemChangeWebhookApiwebhookitemchangePOST308870D2` | AWS::ApiGateway::Method | `aws_api_gateway_method.this["item-change-webhook-api:/webhook/item-change:POST"] (+ _integration, _method_response, _integration_response)` |
| Core | `ItemChangeWebhookApiwebhookitemchangePOSTApiPermissionMSAICoreStackItemChangeWebhookApi08E7ED17POSTwebhookitemchangeABFE16F5` | AWS::Lambda::Permission | `aws_lambda_permission.this["item-change-webhook/post/webhook/item-change"]` |
| Core | `ItemChangeWebhookApiwebhookitemchangePOSTApiPermissionTestMSAICoreStackItemChangeWebhookApi08E7ED17POSTwebhookitemchangeFAD111A8` | AWS::Lambda::Permission | `aws_lambda_permission.this["item-change-webhook/test/post/webhook/item-change"]` |
| Core | `ItemChangeWebhookApiwebhookitemcreateC55B2F84` | AWS::ApiGateway::Resource | `aws_api_gateway_resource.l2["item-change-webhook-api:/webhook/item-create"]` |
| Core | `ItemChangeWebhookApiwebhookitemcreatePOST7E5EF31C` | AWS::ApiGateway::Method | `aws_api_gateway_method.this["item-change-webhook-api:/webhook/item-create:POST"] (+ _integration, _method_response, _integration_response)` |
| Core | `ItemChangeWebhookApiwebhookitemembedEBD4877A` | AWS::ApiGateway::Resource | `aws_api_gateway_resource.l2["item-change-webhook-api:/webhook/item-embed"]` |
| Core | `ItemChangeWebhookApiwebhookitemembedPOST3B4A01B9` | AWS::ApiGateway::Method | `aws_api_gateway_method.this["item-change-webhook-api:/webhook/item-embed:POST"] (+ _integration, _method_response, _integration_response)` |
| Core | `ItemChangeWebhookHandlerD45CA2AA` | AWS::Lambda::Function | `aws_lambda_function.this["item-change-webhook"]` |
| Core | `ItemChangeWebhookHandlerServiceRole88B03FE5` | AWS::IAM::Role | `aws_iam_role.lambda["item-change-webhook"]` |
| Core | `ItemChangeWebhookHandlerServiceRoleDefaultPolicy758E83AE` | AWS::IAM::Policy | `aws_iam_role_policy.lambda["item-change-webhook"]` |
| Core | `ItemCreateWebhookHandler57000403` | AWS::Lambda::Function | `aws_lambda_function.this["item-create-webhook"]` |
| Core | `ItemCreateWebhookHandlerServiceRole0428DDDF` | AWS::IAM::Role | `aws_iam_role.lambda["item-create-webhook"]` |
| Core | `ItemCreateWebhookHandlerServiceRoleDefaultPolicy2F737D80` | AWS::IAM::Policy | `aws_iam_role_policy.lambda["item-create-webhook"]` |
| Core | `LottieTemplatesBucketDDFE1D7F` | AWS::S3::Bucket | `aws_s3_bucket.this["lottie-templates"] (+ _versioning, _lifecycle_configuration)` |
| Core | `LottieTemplatesBucketPolicyD275B9B6` | AWS::S3::BucketPolicy | `aws_s3_bucket_policy.this["lottie-templates"]` |
| Core | `LottieTemplatesDeploymentAwsCliLayerC1981A94` | AWS::Lambda::LayerVersion | `not translated (BucketDeployment AwsCli layer)` |
| Core | `LottieTemplatesDeploymentCustomResourceB8668C74` | Custom::CDKBucketDeployment | `aws_s3_object.lottie_template[*]` |
| Core | `MediaAnalysisBucketAutoDeleteObjectsCustomResourceA09BA178` | Custom::S3AutoDeleteObjects | `force_destroy on aws_s3_bucket.this` |
| Core | `MediaAnalysisBucketE112EE8E` | AWS::S3::Bucket | `aws_s3_bucket.this["media-analysis"] (+ _versioning, _lifecycle_configuration)` |
| Core | `MediaAnalysisBucketNameParameter40E1724B` | AWS::SSM::Parameter | `aws_ssm_parameter.this["infrastructure/media-analysis-bucket-name"]` |
| Core | `MediaAnalysisBucketPolicy84D33DD9` | AWS::S3::BucketPolicy | `aws_s3_bucket_policy.this["media-analysis"]` |
| Core | `MediaConvertRole031A64A9` | AWS::IAM::Role | `aws_iam_role.service["media-convert-role"]` |
| Core | `MimirApiKey796A9903` | AWS::SecretsManager::Secret | `aws_secretsmanager_secret.this["mimir-api-key"] (+ _version)` |
| Core | `MimirApiKeyArnParameter2D5E4EF5` | AWS::SSM::Parameter | `aws_ssm_parameter.this["infrastructure/mimir-api-key-arn"]` |
| Core | `MimirAssetHandlerD6B37DEC` | AWS::Lambda::Function | `aws_lambda_function.this["mimir-asset-handler-infra"]` |
| Core | `MimirAssetHandlerServiceRoleDefaultPolicyEBF567CC` | AWS::IAM::Policy | `aws_iam_role_policy.lambda["mimir-asset-handler-infra"]` |
| Core | `MimirAssetHandlerServiceRoleEA009294` | AWS::IAM::Role | `aws_iam_role.lambda["mimir-asset-handler-infra"]` |
| Core | `MimirCustomActionHandler1A3C92F4` | AWS::Lambda::Function | `aws_lambda_function.this["mimir-handler"]` |
| Core | `MimirCustomActionHandlerServiceRole949136C5` | AWS::IAM::Role | `aws_iam_role.lambda["mimir-handler"]` |
| Core | `MimirCustomActionHandlerServiceRoleDefaultPolicy2BEFBD94` | AWS::IAM::Policy | `aws_iam_role_policy.lambda["mimir-handler"]` |
| Core | `MimirCustomActionsApi7A1E1A5B` | AWS::ApiGateway::RestApi | `aws_api_gateway_rest_api.this["mimir-custom-actions-api"]` |
| Core | `MimirCustomActionsApiAccount24D4A7C9` | AWS::ApiGateway::Account | `aws_api_gateway_account.this[0]` |
| Core | `MimirCustomActionsApiCloudWatchRole00D4CD06` | AWS::IAM::Role | `aws_iam_role.apigw_cloudwatch[0]` |
| Core | `MimirCustomActionsApiDeploymentA6EECF719416bee91f6e62c6dd689f5a889e26f2` | AWS::ApiGateway::Deployment | `aws_api_gateway_deployment.this["mimir-custom-actions-api"]` |
| Core | `MimirCustomActionsApiDeploymentStageprod26EFCB14` | AWS::ApiGateway::Stage | `aws_api_gateway_stage.this["mimir-custom-actions-api"]` |
| Core | `MimirCustomActionsApiLogs56C89CD7` | AWS::Logs::LogGroup | `aws_cloudwatch_log_group.this["mimir-custom-actions-api-logs"]` |
| Core | `MimirCustomActionsApiOPTIONS790B9990` | AWS::ApiGateway::Method | `aws_api_gateway_method.this["mimir-custom-actions-api:/:OPTIONS"] (+ _integration, _method_response, _integration_response)` |
| Core | `MimirCustomActionsApiactionsBB8E40C9` | AWS::ApiGateway::Resource | `aws_api_gateway_resource.l1["mimir-custom-actions-api:/actions"]` |
| Core | `MimirCustomActionsApiactionsOPTIONSDDFB21B3` | AWS::ApiGateway::Method | `aws_api_gateway_method.this["mimir-custom-actions-api:/actions:OPTIONS"] (+ _integration, _method_response, _integration_response)` |
| Core | `MimirCustomActionsApiactionschapterizeFA7E7292` | AWS::ApiGateway::Resource | `aws_api_gateway_resource.l2["mimir-custom-actions-api:/actions/chapterize"]` |
| Core | `MimirCustomActionsApiactionschapterizeOPTIONS68B5B8E0` | AWS::ApiGateway::Method | `aws_api_gateway_method.this["mimir-custom-actions-api:/actions/chapterize:OPTIONS"] (+ _integration, _method_response, _integration_response)` |
| Core | `MimirCustomActionsApiactionschapterizePOST99371659` | AWS::ApiGateway::Method | `aws_api_gateway_method.this["mimir-custom-actions-api:/actions/chapterize:POST"] (+ _integration, _method_response, _integration_response)` |
| Core | `MimirCustomActionsApiactionschapterizePOSTApiPermissionMSAICoreStackMimirCustomActionsApiD7382D1FPOSTactionschapterize52CE08D7` | AWS::Lambda::Permission | `aws_lambda_permission.this["mimir-handler/post/actions/chapterize"]` |
| Core | `MimirCustomActionsApiactionschapterizePOSTApiPermissionTestMSAICoreStackMimirCustomActionsApiD7382D1FPOSTactionschapterize5361847B` | AWS::Lambda::Permission | `aws_lambda_permission.this["mimir-handler/test/post/actions/chapterize"]` |
| Core | `MimirCustomActionsApiactionsgenerateaivo2F811897` | AWS::ApiGateway::Resource | `aws_api_gateway_resource.l2["mimir-custom-actions-api:/actions/generate-ai-vo"]` |
| Core | `MimirCustomActionsApiactionsgenerateaivoOPTIONSF2C0A492` | AWS::ApiGateway::Method | `aws_api_gateway_method.this["mimir-custom-actions-api:/actions/generate-ai-vo:OPTIONS"] (+ _integration, _method_response, _integration_response)` |
| Core | `MimirCustomActionsApiactionsgenerateaivoPOSTApiPermissionMSAICoreStackMimirCustomActionsApiD7382D1FPOSTactionsgenerateaivoC32FAC12` | AWS::Lambda::Permission | `aws_lambda_permission.this["saga-action-handler/post/actions/generate-ai-vo"]` |
| Core | `MimirCustomActionsApiactionsgenerateaivoPOSTApiPermissionTestMSAICoreStackMimirCustomActionsApiD7382D1FPOSTactionsgenerateaivoB48B518E` | AWS::Lambda::Permission | `aws_lambda_permission.this["saga-action-handler/test/post/actions/generate-ai-vo"]` |
| Core | `MimirCustomActionsApiactionsgenerateaivoPOSTC8B233C4` | AWS::ApiGateway::Method | `aws_api_gateway_method.this["mimir-custom-actions-api:/actions/generate-ai-vo:POST"] (+ _integration, _method_response, _integration_response)` |
| Core | `MimirCustomActionsApiactionsgeneratepackageB9A678A0` | AWS::ApiGateway::Resource | `aws_api_gateway_resource.l2["mimir-custom-actions-api:/actions/generate-package"]` |
| Core | `MimirCustomActionsApiactionsgeneratepackageOPTIONS811EF5BA` | AWS::ApiGateway::Method | `aws_api_gateway_method.this["mimir-custom-actions-api:/actions/generate-package:OPTIONS"] (+ _integration, _method_response, _integration_response)` |
| Core | `MimirCustomActionsApiactionsgeneratepackagePOST45876A07` | AWS::ApiGateway::Method | `aws_api_gateway_method.this["mimir-custom-actions-api:/actions/generate-package:POST"] (+ _integration, _method_response, _integration_response)` |
| Core | `MimirCustomActionsApiactionsgeneratepackagePOSTApiPermissionMSAICoreStackMimirCustomActionsApiD7382D1FPOSTactionsgeneratepackage642DEF16` | AWS::Lambda::Permission | `aws_lambda_permission.this["saga-action-handler/post/actions/generate-package"]` |
| Core | `MimirCustomActionsApiactionsgeneratepackagePOSTApiPermissionTestMSAICoreStackMimirCustomActionsApiD7382D1FPOSTactionsgeneratepackage45CBB203` | AWS::Lambda::Permission | `aws_lambda_permission.this["saga-action-handler/test/post/actions/generate-package"]` |
| Core | `MimirCustomActionsApiactionsgeneratevo18CFDA55` | AWS::ApiGateway::Resource | `aws_api_gateway_resource.l2["mimir-custom-actions-api:/actions/generate-vo"]` |
| Core | `MimirCustomActionsApiactionsgeneratevoOPTIONSCACE7B23` | AWS::ApiGateway::Method | `aws_api_gateway_method.this["mimir-custom-actions-api:/actions/generate-vo:OPTIONS"] (+ _integration, _method_response, _integration_response)` |
| Core | `MimirCustomActionsApiactionsgeneratevoPOST5875BA3D` | AWS::ApiGateway::Method | `aws_api_gateway_method.this["mimir-custom-actions-api:/actions/generate-vo:POST"] (+ _integration, _method_response, _integration_response)` |
| Core | `MimirCustomActionsApiactionsgeneratevoPOSTApiPermissionMSAICoreStackMimirCustomActionsApiD7382D1FPOSTactionsgeneratevo1F277083` | AWS::Lambda::Permission | `aws_lambda_permission.this["saga-action-handler/post/actions/generate-vo"]` |
| Core | `MimirCustomActionsApiactionsgeneratevoPOSTApiPermissionTestMSAICoreStackMimirCustomActionsApiD7382D1FPOSTactionsgeneratevo2378D60B` | AWS::Lambda::Permission | `aws_lambda_permission.this["saga-action-handler/test/post/actions/generate-vo"]` |
| Core | `MimirCustomActionsApiactionsgeneratevosot56A7EA96` | AWS::ApiGateway::Resource | `aws_api_gateway_resource.l2["mimir-custom-actions-api:/actions/generate-vosot"]` |
| Core | `MimirCustomActionsApiactionsgeneratevosotOPTIONS5D2071E0` | AWS::ApiGateway::Method | `aws_api_gateway_method.this["mimir-custom-actions-api:/actions/generate-vosot:OPTIONS"] (+ _integration, _method_response, _integration_response)` |
| Core | `MimirCustomActionsApiactionsgeneratevosotPOST28B1057C` | AWS::ApiGateway::Method | `aws_api_gateway_method.this["mimir-custom-actions-api:/actions/generate-vosot:POST"] (+ _integration, _method_response, _integration_response)` |
| Core | `MimirCustomActionsApiactionsgeneratevosotPOSTApiPermissionMSAICoreStackMimirCustomActionsApiD7382D1FPOSTactionsgeneratevosot4FC08A0E` | AWS::Lambda::Permission | `aws_lambda_permission.this["saga-action-handler/post/actions/generate-vosot"]` |
| Core | `MimirCustomActionsApiactionsgeneratevosotPOSTApiPermissionTestMSAICoreStackMimirCustomActionsApiD7382D1FPOSTactionsgeneratevosotEDCCC769` | AWS::Lambda::Permission | `aws_lambda_permission.this["saga-action-handler/test/post/actions/generate-vosot"]` |
| Core | `MimirCustomActionsApiactionsreframe1173C0340B` | AWS::ApiGateway::Resource | `aws_api_gateway_resource.l2["mimir-custom-actions-api:/actions/reframe-1-1"]` |
| Core | `MimirCustomActionsApiactionsreframe11OPTIONS3EEF28EE` | AWS::ApiGateway::Method | `aws_api_gateway_method.this["mimir-custom-actions-api:/actions/reframe-1-1:OPTIONS"] (+ _integration, _method_response, _integration_response)` |
| Core | `MimirCustomActionsApiactionsreframe11POSTApiPermissionMSAICoreStackMimirCustomActionsApiD7382D1FPOSTactionsreframe115531626A` | AWS::Lambda::Permission | `aws_lambda_permission.this["mimir-handler/post/actions/reframe-1-1"]` |
| Core | `MimirCustomActionsApiactionsreframe11POSTApiPermissionTestMSAICoreStackMimirCustomActionsApiD7382D1FPOSTactionsreframe113096A2EB` | AWS::Lambda::Permission | `aws_lambda_permission.this["mimir-handler/test/post/actions/reframe-1-1"]` |
| Core | `MimirCustomActionsApiactionsreframe11POSTFD9A5D94` | AWS::ApiGateway::Method | `aws_api_gateway_method.this["mimir-custom-actions-api:/actions/reframe-1-1:POST"] (+ _integration, _method_response, _integration_response)` |
| Core | `MimirCustomActionsApiactionsreframe4567EDC441` | AWS::ApiGateway::Resource | `aws_api_gateway_resource.l2["mimir-custom-actions-api:/actions/reframe-4-5"]` |
| Core | `MimirCustomActionsApiactionsreframe45OPTIONS4D113949` | AWS::ApiGateway::Method | `aws_api_gateway_method.this["mimir-custom-actions-api:/actions/reframe-4-5:OPTIONS"] (+ _integration, _method_response, _integration_response)` |
| Core | `MimirCustomActionsApiactionsreframe45POST711F51F6` | AWS::ApiGateway::Method | `aws_api_gateway_method.this["mimir-custom-actions-api:/actions/reframe-4-5:POST"] (+ _integration, _method_response, _integration_response)` |
| Core | `MimirCustomActionsApiactionsreframe45POSTApiPermissionMSAICoreStackMimirCustomActionsApiD7382D1FPOSTactionsreframe4515942145` | AWS::Lambda::Permission | `aws_lambda_permission.this["mimir-handler/post/actions/reframe-4-5"]` |
| Core | `MimirCustomActionsApiactionsreframe45POSTApiPermissionTestMSAICoreStackMimirCustomActionsApiD7382D1FPOSTactionsreframe45ECC96311` | AWS::Lambda::Permission | `aws_lambda_permission.this["mimir-handler/test/post/actions/reframe-4-5"]` |
| Core | `MimirCustomActionsApiactionsreframe91680F4171B` | AWS::ApiGateway::Resource | `aws_api_gateway_resource.l2["mimir-custom-actions-api:/actions/reframe-9-16"]` |
| Core | `MimirCustomActionsApiactionsreframe916OPTIONSE1E956EB` | AWS::ApiGateway::Method | `aws_api_gateway_method.this["mimir-custom-actions-api:/actions/reframe-9-16:OPTIONS"] (+ _integration, _method_response, _integration_response)` |
| Core | `MimirCustomActionsApiactionsreframe916POSTApiPermissionMSAICoreStackMimirCustomActionsApiD7382D1FPOSTactionsreframe9169B3441C3` | AWS::Lambda::Permission | `aws_lambda_permission.this["mimir-handler/post/actions/reframe-9-16"]` |
| Core | `MimirCustomActionsApiactionsreframe916POSTApiPermissionTestMSAICoreStackMimirCustomActionsApiD7382D1FPOSTactionsreframe916971F00DD` | AWS::Lambda::Permission | `aws_lambda_permission.this["mimir-handler/test/post/actions/reframe-9-16"]` |
| Core | `MimirCustomActionsApiactionsreframe916POSTC36EC3F7` | AWS::ApiGateway::Method | `aws_api_gateway_method.this["mimir-custom-actions-api:/actions/reframe-9-16:POST"] (+ _integration, _method_response, _integration_response)` |
| Core | `MimirCustomActionsApiactionsreframecustomC6D90CC1` | AWS::ApiGateway::Resource | `aws_api_gateway_resource.l2["mimir-custom-actions-api:/actions/reframe-custom"]` |
| Core | `MimirCustomActionsApiactionsreframecustomOPTIONS94669F21` | AWS::ApiGateway::Method | `aws_api_gateway_method.this["mimir-custom-actions-api:/actions/reframe-custom:OPTIONS"] (+ _integration, _method_response, _integration_response)` |
| Core | `MimirCustomActionsApiactionsreframecustomPOSTA76486FA` | AWS::ApiGateway::Method | `aws_api_gateway_method.this["mimir-custom-actions-api:/actions/reframe-custom:POST"] (+ _integration, _method_response, _integration_response)` |
| Core | `MimirCustomActionsApiactionsreframecustomPOSTApiPermissionMSAICoreStackMimirCustomActionsApiD7382D1FPOSTactionsreframecustomE22C1959` | AWS::Lambda::Permission | `aws_lambda_permission.this["mimir-handler/post/actions/reframe-custom"]` |
| Core | `MimirCustomActionsApiactionsreframecustomPOSTApiPermissionTestMSAICoreStackMimirCustomActionsApiD7382D1FPOSTactionsreframecustomFB517B10` | AWS::Lambda::Permission | `aws_lambda_permission.this["mimir-handler/test/post/actions/reframe-custom"]` |
| Core | `MimirCustomActionsApiactionsreframewithgraphicsC5C96D1E` | AWS::ApiGateway::Resource | `aws_api_gateway_resource.l2["mimir-custom-actions-api:/actions/reframe-with-graphics"]` |
| Core | `MimirCustomActionsApiactionsreframewithgraphicsOPTIONS17125A8C` | AWS::ApiGateway::Method | `aws_api_gateway_method.this["mimir-custom-actions-api:/actions/reframe-with-graphics:OPTIONS"] (+ _integration, _method_response, _integration_response)` |
| Core | `MimirCustomActionsApiactionsreframewithgraphicsPOST147ED70C` | AWS::ApiGateway::Method | `aws_api_gateway_method.this["mimir-custom-actions-api:/actions/reframe-with-graphics:POST"] (+ _integration, _method_response, _integration_response)` |
| Core | `MimirCustomActionsApiactionsreframewithgraphicsPOSTApiPermissionMSAICoreStackMimirCustomActionsApiD7382D1FPOSTactionsreframewithgraphics413D18E6` | AWS::Lambda::Permission | `aws_lambda_permission.this["mimir-handler/post/actions/reframe-with-graphics"]` |
| Core | `MimirCustomActionsApiactionsreframewithgraphicsPOSTApiPermissionTestMSAICoreStackMimirCustomActionsApiD7382D1FPOSTactionsreframewithgraphics3E045342` | AWS::Lambda::Permission | `aws_lambda_permission.this["mimir-handler/test/post/actions/reframe-with-graphics"]` |
| Core | `MimirCustomActionsApiactionsstoryresearch12B76D09` | AWS::ApiGateway::Resource | `aws_api_gateway_resource.l2["mimir-custom-actions-api:/actions/story-research"]` |
| Core | `MimirCustomActionsApiactionsstoryresearchOPTIONS2291FAA0` | AWS::ApiGateway::Method | `aws_api_gateway_method.this["mimir-custom-actions-api:/actions/story-research:OPTIONS"] (+ _integration, _method_response, _integration_response)` |
| Core | `MimirCustomActionsApiactionsstoryresearchPOSTApiPermissionMSAICoreStackMimirCustomActionsApiD7382D1FPOSTactionsstoryresearchAEA87E44` | AWS::Lambda::Permission | `aws_lambda_permission.this["saga-action-handler/post/actions/story-research"]` |
| Core | `MimirCustomActionsApiactionsstoryresearchPOSTApiPermissionTestMSAICoreStackMimirCustomActionsApiD7382D1FPOSTactionsstoryresearchD534378B` | AWS::Lambda::Permission | `aws_lambda_permission.this["saga-action-handler/test/post/actions/story-research"]` |
| Core | `MimirCustomActionsApiactionsstoryresearchPOSTCE9498F2` | AWS::ApiGateway::Method | `aws_api_gateway_method.this["mimir-custom-actions-api:/actions/story-research:POST"] (+ _integration, _method_response, _integration_response)` |
| Core | `MimirCustomActionsApiactionssummarizerB0F251A9` | AWS::ApiGateway::Resource | `aws_api_gateway_resource.l2["mimir-custom-actions-api:/actions/summarizer"]` |
| Core | `MimirCustomActionsApiactionssummarizerOPTIONSDAFD535F` | AWS::ApiGateway::Method | `aws_api_gateway_method.this["mimir-custom-actions-api:/actions/summarizer:OPTIONS"] (+ _integration, _method_response, _integration_response)` |
| Core | `MimirCustomActionsApiactionssummarizerPOSTApiPermissionMSAICoreStackMimirCustomActionsApiD7382D1FPOSTactionssummarizer879ED4F2` | AWS::Lambda::Permission | `aws_lambda_permission.this["mimir-handler/post/actions/summarizer"]` |
| Core | `MimirCustomActionsApiactionssummarizerPOSTApiPermissionTestMSAICoreStackMimirCustomActionsApiD7382D1FPOSTactionssummarizer098C1654` | AWS::Lambda::Permission | `aws_lambda_permission.this["mimir-handler/test/post/actions/summarizer"]` |
| Core | `MimirCustomActionsApiactionssummarizerPOSTBEF36E64` | AWS::ApiGateway::Method | `aws_api_gateway_method.this["mimir-custom-actions-api:/actions/summarizer:POST"] (+ _integration, _method_response, _integration_response)` |
| Core | `MimirCustomActionsApiactionsverticalreframeC75FEF81` | AWS::ApiGateway::Resource | `aws_api_gateway_resource.l2["mimir-custom-actions-api:/actions/vertical-reframe"]` |
| Core | `MimirCustomActionsApiactionsverticalreframeOPTIONS0DAF2F92` | AWS::ApiGateway::Method | `aws_api_gateway_method.this["mimir-custom-actions-api:/actions/vertical-reframe:OPTIONS"] (+ _integration, _method_response, _integration_response)` |
| Core | `MimirCustomActionsApiactionsverticalreframePOSTAFB5D1F3` | AWS::ApiGateway::Method | `aws_api_gateway_method.this["mimir-custom-actions-api:/actions/vertical-reframe:POST"] (+ _integration, _method_response, _integration_response)` |
| Core | `MimirCustomActionsApiactionsverticalreframePOSTApiPermissionMSAICoreStackMimirCustomActionsApiD7382D1FPOSTactionsverticalreframeD99E4482` | AWS::Lambda::Permission | `aws_lambda_permission.this["mimir-handler/post/actions/vertical-reframe"]` |
| Core | `MimirCustomActionsApiactionsverticalreframePOSTApiPermissionTestMSAICoreStackMimirCustomActionsApiD7382D1FPOSTactionsverticalreframeC1A37B15` | AWS::Lambda::Permission | `aws_lambda_permission.this["mimir-handler/test/post/actions/vertical-reframe"]` |
| Core | `MimirDetailsHandler06640150` | AWS::Lambda::Function | `aws_lambda_function.this["mimir-details-handler-infra"]` |
| Core | `MimirDetailsHandlerInvoketnlpEgfIKpZyEIAINyVhXFSIfV5EJ7IaMp0cNGOc8035E40E` | AWS::Lambda::Permission | `aws_lambda_permission.this["mimir-details-handler-infra/states"]` |
| Core | `MimirDetailsHandlerServiceRoleB73425AC` | AWS::IAM::Role | `aws_iam_role.lambda["mimir-details-handler-infra"]` |
| Core | `MimirDetailsHandlerServiceRoleDefaultPolicy41A81802` | AWS::IAM::Policy | `aws_iam_role_policy.lambda["mimir-details-handler-infra"]` |
| Core | `MimirLoggingHandlerE79348EC` | AWS::Lambda::Function | `aws_lambda_function.this["mimir-logging-handler"]` |
| Core | `MimirLoggingHandlerInvoketnlpEgfIKpZyEIAINyVhXFSIfV5EJ7IaMp0cNGOc14ED3526` | AWS::Lambda::Permission | `aws_lambda_permission.this["mimir-logging-handler/states"]` |
| Core | `MimirLoggingHandlerServiceRole53C83D3D` | AWS::IAM::Role | `aws_iam_role.lambda["mimir-logging-handler"]` |
| Core | `MimirLoggingHandlerServiceRoleDefaultPolicy866A3A73` | AWS::IAM::Policy | `aws_iam_role_policy.lambda["mimir-logging-handler"]` |
| Core | `MimirUpdateHandler4456B0A5` | AWS::Lambda::Function | `aws_lambda_function.this["mimir-update-handler-infra"]` |
| Core | `MimirUpdateHandlerInvoketnlpEgfIKpZyEIAINyVhXFSIfV5EJ7IaMp0cNGOc7BA9BC59` | AWS::Lambda::Permission | `aws_lambda_permission.this["mimir-update-handler-infra/states"]` |
| Core | `MimirUpdateHandlerServiceRoleC7FA0276` | AWS::IAM::Role | `aws_iam_role.lambda["mimir-update-handler-infra"]` |
| Core | `MimirUpdateHandlerServiceRoleDefaultPolicyCDC4F384` | AWS::IAM::Policy | `aws_iam_role_policy.lambda["mimir-update-handler-infra"]` |
| Core | `MimirWebhookTokenB2C8376F` | AWS::SecretsManager::Secret | `aws_secretsmanager_secret.this["mimir-webhook-token"] (+ _version)` |
| Core | `MimirWebhooksApiLogsC682ACB0` | AWS::Logs::LogGroup | `aws_cloudwatch_log_group.this["mimir-webhooks-api-logs"]` |
| Core | `ReframeCustomCmafHandlerA331DAD5` | AWS::Lambda::Function | `aws_lambda_function.this["reframe-custom-cmaf-handler"]` |
| Core | `ReframeCustomCmafHandlerServiceRoleDefaultPolicy678EB25F` | AWS::IAM::Policy | `aws_iam_role_policy.lambda["reframe-custom-cmaf-handler"]` |
| Core | `ReframeCustomCmafHandlerServiceRoleE554F30E` | AWS::IAM::Role | `aws_iam_role.lambda["reframe-custom-cmaf-handler"]` |
| Core | `ReframeCustomEiHandler7EF80104` | AWS::Lambda::Function | `aws_lambda_function.this["reframe-custom-ei-handler"]` |
| Core | `ReframeCustomEiHandlerServiceRoleD4907B5A` | AWS::IAM::Role | `aws_iam_role.lambda["reframe-custom-ei-handler"]` |
| Core | `ReframeCustomEiHandlerServiceRoleDefaultPolicyD65A88A2` | AWS::IAM::Policy | `aws_iam_role_policy.lambda["reframe-custom-ei-handler"]` |
| Core | `ReframeCustomMediaConvertHandler2B8E6952` | AWS::Lambda::Function | `aws_lambda_function.this["reframe-custom-mediaconvert-handler"]` |
| Core | `ReframeCustomMediaConvertHandlerServiceRoleDAE530EC` | AWS::IAM::Role | `aws_iam_role.lambda["reframe-custom-mediaconvert-handler"]` |
| Core | `ReframeCustomMediaConvertHandlerServiceRoleDefaultPolicyC7A7533D` | AWS::IAM::Policy | `aws_iam_role_policy.lambda["reframe-custom-mediaconvert-handler"]` |
| Core | `ReframeCustomSceneAnalysisHandler222DA2D1` | AWS::Lambda::Function | `aws_lambda_function.this["reframe-custom-scene-analysis-handler"]` |
| Core | `ReframeCustomSceneAnalysisHandlerServiceRole775A23FA` | AWS::IAM::Role | `aws_iam_role.lambda["reframe-custom-scene-analysis-handler"]` |
| Core | `ReframeCustomSceneAnalysisHandlerServiceRoleDefaultPolicyC4DFE5B9` | AWS::IAM::Policy | `aws_iam_role_policy.lambda["reframe-custom-scene-analysis-handler"]` |
| Core | `ReframeCustomStateMachineArnParam22A7C7DB` | AWS::SSM::Parameter | `aws_ssm_parameter.this["fonn-custom-actions/reframe-custom/state-machine-arn"]` |
| Core | `ReframeCustomStateMachineLogsEB05B306` | AWS::Logs::LogGroup | `aws_cloudwatch_log_group.this["reframe-custom-state-machine-logs"]` |
| Core | `ReframeCustomStitchHandler9FA8DA72` | AWS::Lambda::Function | `aws_lambda_function.this["reframe-custom-stitch-handler"]` |
| Core | `ReframeCustomStitchHandlerServiceRole4A3B2491` | AWS::IAM::Role | `aws_iam_role.lambda["reframe-custom-stitch-handler"]` |
| Core | `ReframeCustomStitchHandlerServiceRoleDefaultPolicy6DA5CF7B` | AWS::IAM::Policy | `aws_iam_role_policy.lambda["reframe-custom-stitch-handler"]` |
| Core | `ReframeCustomTileHandler80D29FC6` | AWS::Lambda::Function | `aws_lambda_function.this["reframe-custom-tile-handler"]` |
| Core | `ReframeCustomTileHandlerServiceRoleDefaultPolicyA3CD1E39` | AWS::IAM::Policy | `aws_iam_role_policy.lambda["reframe-custom-tile-handler"]` |
| Core | `ReframeCustomTileHandlerServiceRoleF3F41605` | AWS::IAM::Role | `aws_iam_role.lambda["reframe-custom-tile-handler"]` |
| Core | `ReframeWithGraphicsStateMachineLogsABD65BA7` | AWS::Logs::LogGroup | `aws_cloudwatch_log_group.this["reframe-with-graphics-state-machine-logs"]` |
| Core | `ReframedVideoBucket44BDEB13` | AWS::S3::Bucket | `aws_s3_bucket.this["reframed-videos"] (+ _versioning, _lifecycle_configuration)` |
| Core | `ReframedVideoBucketPolicy8669AD23` | AWS::S3::BucketPolicy | `aws_s3_bucket_policy.this["reframed-videos"]` |
| Core | `RegisterMimirIntegrationsE6E341D5` | AWS::Lambda::Function | `aws_lambda_function.this["register-mimir-integrations"]` |
| Core | `RegisterMimirIntegrationsServiceRoleA014D631` | AWS::IAM::Role | `aws_iam_role.lambda["register-mimir-integrations"]` |
| Core | `RegisterMimirIntegrationsServiceRoleDefaultPolicy0E9AE3C2` | AWS::IAM::Policy | `aws_iam_role_policy.lambda["register-mimir-integrations"]` |
| Core | `RoughCutStateMachineLogsFFFB6460` | AWS::Logs::LogGroup | `aws_cloudwatch_log_group.this["rough-cut-state-machine-logs"]` |
| Core | `SagaActionHandler7784C78E` | AWS::Lambda::Function | `aws_lambda_function.this["saga-action-handler"]` |
| Core | `SagaActionHandlerServiceRoleDefaultPolicy449C5BA8` | AWS::IAM::Policy | `aws_iam_role_policy.lambda["saga-action-handler"]` |
| Core | `SagaActionHandlerServiceRoleF6E63108` | AWS::IAM::Role | `aws_iam_role.lambda["saga-action-handler"]` |
| Core | `SagaActionsApiKey52629A2B` | AWS::SecretsManager::Secret | `aws_secretsmanager_secret.this["saga-actions-api-key"] (+ _version)` |
| Core | `SagaApiKeyArnParameterBC116A08` | AWS::SSM::Parameter | `aws_ssm_parameter.this["infrastructure/saga-api-key-arn"]` |
| Core | `SagaApiKeyC1DCCA0D` | AWS::SecretsManager::Secret | `aws_secretsmanager_secret.this["saga-api-key"] (+ _version)` |
| Core | `SagaApiUrlAAFA995B` | AWS::SecretsManager::Secret | `aws_secretsmanager_secret.this["saga-api-url"] (+ _version)` |
| Core | `SagaApiUrlArnParameter3655C5CB` | AWS::SSM::Parameter | `aws_ssm_parameter.this["infrastructure/saga-api-url-arn"]` |
| Core | `SagaFeedItemsTable3B558E70` | AWS::DynamoDB::Table | `aws_dynamodb_table.this["saga-feed-items"]` |
| Core | `SagaFeedItemsTableNameParameter64608B89` | AWS::SSM::Parameter | `aws_ssm_parameter.this["saga-feeds/dynamodb/table-name"]` |
| Core | `SagaFeedsWebhookLogGroupB44635C0` | AWS::Logs::LogGroup | `aws_cloudwatch_log_group.this["saga-feeds-webhook-log-group"]` |
| Core | `StabilityAnalysisHandler8B27D4AA` | AWS::Lambda::Function | `aws_lambda_function.this["stability-analysis-handler"]` |
| Core | `StabilityAnalysisHandlerServiceRole87F1D215` | AWS::IAM::Role | `aws_iam_role.lambda["stability-analysis-handler"]` |
| Core | `StabilityAnalysisHandlerServiceRoleDefaultPolicyF1F88350` | AWS::IAM::Policy | `aws_iam_role_policy.lambda["stability-analysis-handler"]` |
| Core | `StoryContextHandlerDEE23B7C` | AWS::Lambda::Function | `aws_lambda_function.this["story-context-handler"]` |
| Core | `StoryContextHandlerServiceRoleD18A6FD8` | AWS::IAM::Role | `aws_iam_role.lambda["story-context-handler"]` |
| Core | `StoryContextHandlerServiceRoleDefaultPolicyD779B437` | AWS::IAM::Policy | `aws_iam_role_policy.lambda["story-context-handler"]` |
| Core | `StoryResearchHandler3B976C67` | AWS::Lambda::Function | `aws_lambda_function.this["story-research-handler"]` |
| Core | `StoryResearchHandlerServiceRole8435F8BD` | AWS::IAM::Role | `aws_iam_role.lambda["story-research-handler"]` |
| Core | `StoryResearchHandlerServiceRoleDefaultPolicy06A281E9` | AWS::IAM::Policy | `aws_iam_role_policy.lambda["story-research-handler"]` |
| Core | `StoryResearchStateMachineLogs8D9536C0` | AWS::Logs::LogGroup | `aws_cloudwatch_log_group.this["story-research-state-machine-logs"]` |
| Core | `SummarizerHandlerD1526AE1` | AWS::Lambda::Function | `aws_lambda_function.this["summarizer-handler-infra"]` |
| Core | `SummarizerHandlerInvoketnlpEgfIKpZyEIAINyVhXFSIfV5EJ7IaMp0cNGOc2571B580` | AWS::Lambda::Permission | `aws_lambda_permission.this["summarizer-handler-infra/states"]` |
| Core | `SummarizerHandlerServiceRoleDefaultPolicy3598E8EF` | AWS::IAM::Policy | `aws_iam_role_policy.lambda["summarizer-handler-infra"]` |
| Core | `SummarizerHandlerServiceRoleE95EA185` | AWS::IAM::Role | `aws_iam_role.lambda["summarizer-handler-infra"]` |
| Core | `SummarizerStateMachineLogs6401F80A` | AWS::Logs::LogGroup | `aws_cloudwatch_log_group.this["summarizer-state-machine-logs"]` |
| Core | `TranscribeHandler8E4C16AC` | AWS::Lambda::Function | `aws_lambda_function.this["transcribe-handler"]` |
| Core | `TranscribeHandlerServiceRole91A45336` | AWS::IAM::Role | `aws_iam_role.lambda["transcribe-handler"]` |
| Core | `TranscribeHandlerServiceRoleDefaultPolicy2AAC8651` | AWS::IAM::Policy | `aws_iam_role_policy.lambda["transcribe-handler"]` |
| Core | `TranscribeServiceRoleC62C64D7` | AWS::IAM::Role | `aws_iam_role.service["transcribe-service-role"]` |
| Core | `TranscribeServiceRoleDefaultPolicy29E3344D` | AWS::IAM::Policy | `aws_iam_role_policy.service["transcribe-service-role/DefaultPolicy"]` |
| Core | `VectorBucketNameParameter0C14DAB5` | AWS::SSM::Parameter | `aws_ssm_parameter.this["infrastructure/vector-bucket-name"]` |
| Core | `VerticalReframeHandler3958762E` | AWS::Lambda::Function | `aws_lambda_function.this["vertical-reframe-handler"]` |
| Core | `VerticalReframeHandlerServiceRoleB50F421D` | AWS::IAM::Role | `aws_iam_role.lambda["vertical-reframe-handler"]` |
| Core | `VerticalReframeHandlerServiceRoleDefaultPolicy055D636E` | AWS::IAM::Policy | `aws_iam_role_policy.lambda["vertical-reframe-handler"]` |
| Core | `VerticalReframeStateMachineLogs41E949DD` | AWS::Logs::LogGroup | `aws_cloudwatch_log_group.this["vertical-reframe-state-machine-logs"]` |
| Core | `VideoEmbeddingStagingBucket0E74A739` | AWS::S3::Bucket | `aws_s3_bucket.this["video-embedding-staging"] (+ _versioning, _lifecycle_configuration)` |
| Core | `VideoEmbeddingStagingBucketAutoDeleteObjectsCustomResourceACD483BA` | Custom::S3AutoDeleteObjects | `force_destroy on aws_s3_bucket.this` |
| Core | `VideoEmbeddingStagingBucketPolicy864F6B18` | AWS::S3::BucketPolicy | `aws_s3_bucket_policy.this["video-embedding-staging"]` |
| Core | `VideoEmbeddingsVectorBucket` | AWS::S3Vectors::VectorBucket | `aws_s3vectors_vector_bucket.this` |
| Core | `VideoEmbeddingsVectorIndex` | AWS::S3Vectors::Index | `aws_s3vectors_index.this["video-embeddings-index"]` |
| Core | `VideoStagingBucketNameParameterB8DE0027` | AWS::SSM::Parameter | `aws_ssm_parameter.this["infrastructure/video-staging-bucket-name"]` |
| Core | `VideoToS3HandlerBE41A726` | AWS::Lambda::Function | `aws_lambda_function.this["video-to-s3-handler"]` |
| Core | `VideoToS3HandlerServiceRoleB28FC88A` | AWS::IAM::Role | `aws_iam_role.lambda["video-to-s3-handler"]` |
| Core | `VideoToS3HandlerServiceRoleDefaultPolicy411900FC` | AWS::IAM::Policy | `aws_iam_role_policy.lambda["video-to-s3-handler"]` |
| Core | `WebhookApiBaseUrlParameterE0591B0E` | AWS::SSM::Parameter | `aws_ssm_parameter.this["infrastructure/webhook-api-base-url"]` |
| Core | `WebhookTokenAuthorizer48394715` | AWS::ApiGateway::Authorizer | `aws_api_gateway_authorizer.this["webhook-token-authorizer"]` |
| Core | `WebhookTokenAuthorizerHandler6A34E2E4` | AWS::Lambda::Function | `aws_lambda_function.this["webhook-authorizer"]` |
| Core | `WebhookTokenAuthorizerHandlerMSAICoreStackWebhookTokenAuthorizer2CF19CD7Permissions212CAA1C` | AWS::Lambda::Permission | `aws_lambda_permission.this["webhook-authorizer/authorizer"]` |
| Core | `WebhookTokenAuthorizerHandlerServiceRoleDefaultPolicyFC5C78C7` | AWS::IAM::Policy | `aws_iam_role_policy.lambda["webhook-authorizer"]` |
| Core | `WebhookTokenAuthorizerHandlerServiceRoleF8EA40C0` | AWS::IAM::Role | `aws_iam_role.lambda["webhook-authorizer"]` |
| Core | `WebhookTokenSecretArnParameterBE80E275` | AWS::SSM::Parameter | `aws_ssm_parameter.this["infrastructure/webhook-token-secret-arn"]` |
| McpGateway | `GatewayClientIdParameterED089BAE` | AWS::SSM::Parameter | `aws_ssm_parameter.this["fonn-custom-actions/mcp-gateway/client-id"]` |
| McpGateway | `GatewayScopeParameterA8C27DAA` | AWS::SSM::Parameter | `aws_ssm_parameter.this["fonn-custom-actions/mcp-gateway/scope"]` |
| McpGateway | `GatewayTokenUrlParameterFD9E0371` | AWS::SSM::Parameter | `aws_ssm_parameter.this["fonn-custom-actions/mcp-gateway/token-url"]` |
| McpGateway | `GatewayUrlParameter3DD1F504` | AWS::SSM::Parameter | `aws_ssm_parameter.this["fonn-custom-actions/mcp-gateway/url"]` |
| SagaFeeds | `AbcFeedsSourceBucketC740FE08` | AWS::S3::Bucket | `aws_s3_bucket.this["saga-feeds-abc-source"] (+ _versioning, _lifecycle_configuration)` |
| SagaFeeds | `AbcFeedsSourceBucketNotificationsB0E268A5` | Custom::S3BucketNotifications | `aws_s3_bucket_notification.this["saga-feeds-abc-source"]` |
| SagaFeeds | `AbcFeedsSourceBucketPolicyAA6FBEF2` | AWS::S3::BucketPolicy | `aws_s3_bucket_policy.this["saga-feeds-abc-source"]` |
| SagaFeeds | `FeedsDestinationBucketFD001B1D` | AWS::S3::Bucket | `aws_s3_bucket.this["saga-feeds-processed"] (+ _versioning, _lifecycle_configuration)` |
| SagaFeeds | `FeedsDestinationBucketPolicyEE3846DB` | AWS::S3::BucketPolicy | `aws_s3_bucket_policy.this["saga-feeds-processed"]` |
| SagaFeeds | `FoxFeedsSourceBucket9681CC92` | AWS::S3::Bucket | `aws_s3_bucket.this["saga-feeds-fox-source"] (+ _versioning, _lifecycle_configuration)` |
| SagaFeeds | `FoxFeedsSourceBucketNotificationsE92FADE8` | Custom::S3BucketNotifications | `aws_s3_bucket_notification.this["saga-feeds-fox-source"]` |
| SagaFeeds | `FoxFeedsSourceBucketPolicy89A4DFA1` | AWS::S3::BucketPolicy | `aws_s3_bucket_policy.this["saga-feeds-fox-source"]` |
| SagaFeeds | `GetAgentcoreParametersLambda3E3EA825` | AWS::Lambda::Function | `aws_lambda_function.this["get-agentcore-parameters"]` |
| SagaFeeds | `GetAgentcoreParametersLambdaServiceRole49B11EA7` | AWS::IAM::Role | `aws_iam_role.lambda["get-agentcore-parameters"]` |
| SagaFeeds | `GetAgentcoreParametersLambdaServiceRoleDefaultPolicyC57B82CE` | AWS::IAM::Policy | `aws_iam_role_policy.lambda["get-agentcore-parameters"]` |
| SagaFeeds | `InvokeXmlProcessorAgentLambda9DAC31D6` | AWS::Lambda::Function | `aws_lambda_function.this["invoke-xml-processor-agent"]` |
| SagaFeeds | `InvokeXmlProcessorAgentLambdaServiceRole32287F13` | AWS::IAM::Role | `aws_iam_role.lambda["invoke-xml-processor-agent"]` |
| SagaFeeds | `InvokeXmlProcessorAgentLambdaServiceRoleDefaultPolicy3A295340` | AWS::IAM::Policy | `aws_iam_role_policy.lambda["invoke-xml-processor-agent"]` |
| SagaFeeds | `MimirAssetHandlerLambda032AA6A7` | AWS::Lambda::Function | `aws_lambda_function.this["mimir-asset-handler"]` |
| SagaFeeds | `MimirAssetHandlerLambdaServiceRole3225A503` | AWS::IAM::Role | `aws_iam_role.lambda["mimir-asset-handler"]` |
| SagaFeeds | `MimirAssetHandlerLambdaServiceRoleDefaultPolicy2D993D34` | AWS::IAM::Policy | `aws_iam_role_policy.lambda["mimir-asset-handler"]` |
| SagaFeeds | `MimirDetailsHandlerLambda53343DA8` | AWS::Lambda::Function | `aws_lambda_function.this["mimir-details-handler"]` |
| SagaFeeds | `MimirDetailsHandlerLambdaServiceRoleDefaultPolicy06DAF2B5` | AWS::IAM::Policy | `aws_iam_role_policy.lambda["mimir-details-handler"]` |
| SagaFeeds | `MimirDetailsHandlerLambdaServiceRoleF79A23D1` | AWS::IAM::Role | `aws_iam_role.lambda["mimir-details-handler"]` |
| SagaFeeds | `MoveFileToProcessedLambdaD9DF3D3C` | AWS::Lambda::Function | `aws_lambda_function.this["move-file-to-processed"]` |
| SagaFeeds | `MoveFileToProcessedLambdaServiceRoleDF05EE01` | AWS::IAM::Role | `aws_iam_role.lambda["move-file-to-processed"]` |
| SagaFeeds | `MoveFileToProcessedLambdaServiceRoleDefaultPolicyDCAD3F82` | AWS::IAM::Policy | `aws_iam_role_policy.lambda["move-file-to-processed"]` |
| SagaFeeds | `ParseXmlFeedDataLambda93FFA276` | AWS::Lambda::Function | `aws_lambda_function.this["parse-xml-feeddata"]` |
| SagaFeeds | `ParseXmlFeedDataLambdaServiceRole58DA4715` | AWS::IAM::Role | `aws_iam_role.lambda["parse-xml-feeddata"]` |
| SagaFeeds | `ParseXmlFeedDataLambdaServiceRoleDefaultPolicy080B4BAA` | AWS::IAM::Policy | `aws_iam_role_policy.lambda["parse-xml-feeddata"]` |
| SagaFeeds | `S3FeedsEventRule59E63058` | AWS::Events::Rule | `aws_cloudwatch_event_rule.this["s3-feeds-event-rule"] (+ _target)` |
| SagaFeeds | `SagaApiKeyC1DCCA0D` | AWS::SecretsManager::Secret | `aws_secretsmanager_secret.this["saga-feeds-saga-api-key"] (+ _version)` |
| SagaFeeds | `SagaApiUrlAAFA995B` | AWS::SecretsManager::Secret | `aws_secretsmanager_secret.this["saga-feeds-saga-api-url"] (+ _version)` |
| SagaFeeds | `SagaFeedLambda801CC63A` | AWS::Lambda::Function | `aws_lambda_function.this["saga-feed-handler"]` |
| SagaFeeds | `SagaFeedLambdaServiceRole7E87A041` | AWS::IAM::Role | `aws_iam_role.lambda["saga-feed-handler"]` |
| SagaFeeds | `SagaFeedLambdaServiceRoleDefaultPolicy9E4EB12F` | AWS::IAM::Policy | `aws_iam_role_policy.lambda["saga-feed-handler"]` |
| SagaFeeds | `SagaFeedsIngestionLogs7D2278B8` | AWS::Logs::LogGroup | `aws_cloudwatch_log_group.this["saga-feeds-ingestion-logs"]` |
| SagaFeeds | `SagaFeedsIngestionStateMachineEventsRoleDefaultPolicy09CA7416` | AWS::IAM::Policy | `aws_iam_role_policy.service["saga-feeds-ingestion-state-machine-events-role/DefaultPolicy"]` |
| SagaFeeds | `SagaFeedsIngestionStateMachineEventsRoleEDC2091F` | AWS::IAM::Role | `aws_iam_role.service["saga-feeds-ingestion-state-machine-events-role"]` |
| SagaFeeds | `UpdateMimirTitleLambda6E8E1084` | AWS::Lambda::Function | `aws_lambda_function.this["update-mimir-title"]` |
| SagaFeeds | `UpdateMimirTitleLambdaServiceRole10200F00` | AWS::IAM::Role | `aws_iam_role.lambda["update-mimir-title"]` |
| SagaFeeds | `UpdateMimirTitleLambdaServiceRoleDefaultPolicyE57334D7` | AWS::IAM::Policy | `aws_iam_role_policy.lambda["update-mimir-title"]` |

## Stream D (state machines, their roles, AgentCore, MCP gateway, registration, observability)

| Stack | CDK logical id | CloudFormation type |
|---|---|---|
| AgentCore | `MultiAgentCoreAgent0AgentCoreRuntimeBB6DE1C3` | AWS::BedrockAgentCore::Runtime |
| AgentCore | `MultiAgentCoreAgent1AgentCoreRuntime89005432` | AWS::BedrockAgentCore::Runtime |
| AgentCore | `MultiAgentCoreAgent2AgentCoreRuntimeB9BBE3C9` | AWS::BedrockAgentCore::Runtime |
| AgentCore | `MultiAgentCoreSharedMemory6F2FAA55` | AWS::BedrockAgentCore::Memory |
| AgentCore | `MultiAgentCoreSharedMemoryExecutionRole5B02BA07` | AWS::IAM::Role |
| AgentCore | `MultiAgentCoreSharedMemoryExecutionRoleDefaultPolicy2455FBB9` | AWS::IAM::Policy |
| Core | `EmbedVideoContentStateMachine64D631EF` | AWS::StepFunctions::StateMachine |
| Core | `EmbedVideoContentStateMachineRole6A78244A` | AWS::IAM::Role |
| Core | `EmbedVideoContentStateMachineRoleDefaultPolicyD4441B1E` | AWS::IAM::Policy |
| Core | `MimirIntegrationsRegistration` | AWS::CloudFormation::CustomResource |
| Core | `ProcessChapterizeStateMachine5BC90322` | AWS::StepFunctions::StateMachine |
| Core | `ProcessChapterizeStateMachineRole5A85A77E` | AWS::IAM::Role |
| Core | `ProcessChapterizeStateMachineRoleDefaultPolicy670E0DB2` | AWS::IAM::Policy |
| Core | `ProcessSummarizerStateMachineBE4B8A14` | AWS::StepFunctions::StateMachine |
| Core | `ProcessSummarizerStateMachineRole1505DC47` | AWS::IAM::Role |
| Core | `ProcessSummarizerStateMachineRoleDefaultPolicy420D5511` | AWS::IAM::Policy |
| Core | `ReframeCustomStateMachine30B0F267` | AWS::StepFunctions::StateMachine |
| Core | `ReframeCustomStateMachineRoleDefaultPolicyBF6D8260` | AWS::IAM::Policy |
| Core | `ReframeCustomStateMachineRoleECAC28A4` | AWS::IAM::Role |
| Core | `ReframeWithGraphicsStateMachine1A5E4E6D` | AWS::StepFunctions::StateMachine |
| Core | `ReframeWithGraphicsStateMachineRole1FE2E13F` | AWS::IAM::Role |
| Core | `ReframeWithGraphicsStateMachineRoleDefaultPolicy75BA0C91` | AWS::IAM::Policy |
| Core | `RoughCutTimelineStateMachineF5CAE237` | AWS::StepFunctions::StateMachine |
| Core | `RoughCutTimelineStateMachineRole64B41219` | AWS::IAM::Role |
| Core | `RoughCutTimelineStateMachineRoleDefaultPolicyD9E69B86` | AWS::IAM::Policy |
| Core | `SagaFeedsWebhookProcessor132D8364` | AWS::StepFunctions::StateMachine |
| Core | `SagaFeedsWebhookProcessorRole628591CF` | AWS::IAM::Role |
| Core | `SagaFeedsWebhookProcessorRoleDefaultPolicyA45C129B` | AWS::IAM::Policy |
| Core | `StoryResearchStateMachineE25E742C` | AWS::StepFunctions::StateMachine |
| Core | `StoryResearchStateMachineRole935D4131` | AWS::IAM::Role |
| Core | `StoryResearchStateMachineRoleDefaultPolicyCFE5E894` | AWS::IAM::Policy |
| Core | `VerticalReframeStateMachine374D409B` | AWS::StepFunctions::StateMachine |
| Core | `VerticalReframeStateMachineRoleAB678163` | AWS::IAM::Role |
| Core | `VerticalReframeStateMachineRoleDefaultPolicyE09A299E` | AWS::IAM::Policy |
| Core | `WebhookStepFunctionsRole4F05EA5B` | AWS::IAM::Role |
| Core | `WebhookStepFunctionsRoleDefaultPolicy8EB8A8FD` | AWS::IAM::Policy |
| McpGateway | `GatewayRole0A0569CA` | AWS::IAM::Role |
| McpGateway | `GatewayRoleDefaultPolicyF4BF688C` | AWS::IAM::Policy |
| McpGateway | `McpGateway` | AWS::BedrockAgentCore::Gateway |
| McpGateway | `McpGatewayTarget` | AWS::BedrockAgentCore::GatewayTarget |
| McpGateway | `McpGatewayUserPool90D159EA` | AWS::Cognito::UserPool |
| McpGateway | `McpGatewayUserPoolMcpGatewayDomain5EFC9DC5` | AWS::Cognito::UserPoolDomain |
| McpGateway | `McpGatewayUserPoolMcpResourceServerA12CDBD3` | AWS::Cognito::UserPoolResourceServer |
| McpGateway | `McpGatewayUserPoolQuickSuiteClientAC165F27` | AWS::Cognito::UserPoolClient |
| Observability | `BedrockLoggingBucket2F2A2896` | AWS::S3::Bucket |
| Observability | `BedrockLoggingBucketAutoDeleteObjectsCustomResourceC4077338` | Custom::S3AutoDeleteObjects |
| Observability | `BedrockLoggingBucketPolicyF9EADE58` | AWS::S3::BucketPolicy |
| Observability | `BedrockLoggingConfig` | AWS::CloudFormation::CustomResource |
| Observability | `BedrockLoggingRole71F633EF` | AWS::IAM::Role |
| Observability | `BedrockModelInvocationLogs1BB966E3` | AWS::Logs::LogGroup |
| Observability | `ConfigureBedrockLoggingDBE92BF8` | AWS::Lambda::Function |
| Observability | `ConfigureBedrockLoggingServiceRoleDC76AFF7` | AWS::IAM::Role |
| Observability | `ConfigureBedrockLoggingServiceRoleDefaultPolicy7FDE2BBA` | AWS::IAM::Policy |
| Observability | `CustomS3AutoDeleteObjectsCustomResourceProviderHandler9D90184F` | AWS::Lambda::Function |
| Observability | `CustomS3AutoDeleteObjectsCustomResourceProviderRole3B1BD092` | AWS::IAM::Role |
| Observability | `TransactionSearchResourcePolicy` | AWS::Logs::ResourcePolicy |
| Observability | `XRaySpansLogGroupC3770633` | AWS::Logs::LogGroup |
| SagaFeeds | `SagaFeedsIngestionStateMachine7AC5A628` | AWS::StepFunctions::StateMachine |
| SagaFeeds | `SagaFeedsIngestionStateMachineRole155EE0C9` | AWS::IAM::Role |
| SagaFeeds | `SagaFeedsIngestionStateMachineRoleDefaultPolicyC48E134E` | AWS::IAM::Policy |

## Not translated

| Stack | CDK logical id | CloudFormation type | Why |
|---|---|---|---|
| AgentCore | `MultiAgentCoreAgent0BuildCompletionHandler465C2429` | AWS::Lambda::Function | image build plumbing: artifacts module (stream B) |
| AgentCore | `MultiAgentCoreAgent0BuildCompletionHandlerServiceRole37143937` | AWS::IAM::Role | image build plumbing: artifacts module (stream B) |
| AgentCore | `MultiAgentCoreAgent0BuildCompletionRule25E0E732` | AWS::Events::Rule | image build plumbing: artifacts module (stream B) |
| AgentCore | `MultiAgentCoreAgent0BuildCompletionRuleAllowEventRuleMSAIAgentCoreStackMultiAgentCoreAgent0BuildCompletionHandlerAC799B61FEC8D372` | AWS::Lambda::Permission | image build plumbing: artifacts module (stream B) |
| AgentCore | `MultiAgentCoreAgent0BuildTrigger525A29C4` | AWS::CloudFormation::CustomResource | image build plumbing: artifacts module (stream B) |
| AgentCore | `MultiAgentCoreAgent0BuildTriggerFunction3CBF766A` | AWS::Lambda::Function | image build plumbing: artifacts module (stream B) |
| AgentCore | `MultiAgentCoreAgent0BuildTriggerFunctionServiceRoleDefaultPolicyD8156E81` | AWS::IAM::Policy | image build plumbing: artifacts module (stream B) |
| AgentCore | `MultiAgentCoreAgent0BuildTriggerFunctionServiceRoleF1116016` | AWS::IAM::Role | image build plumbing: artifacts module (stream B) |
| AgentCore | `MultiAgentCoreAgent0BuildWaitCondition0CF1D36E` | AWS::CloudFormation::WaitCondition | image build plumbing: artifacts module (stream B) |
| AgentCore | `MultiAgentCoreAgent0BuildWaitHandle62CBFB18` | AWS::CloudFormation::WaitConditionHandle | image build plumbing: artifacts module (stream B) |
| AgentCore | `MultiAgentCoreAgent0CodeBuildProject25C4486E` | AWS::CodeBuild::Project | image build plumbing: artifacts module (stream B) |
| AgentCore | `MultiAgentCoreAgent0CodeBuildProjectRole649884AC` | AWS::IAM::Role | image build plumbing: artifacts module (stream B) |
| AgentCore | `MultiAgentCoreAgent0CodeBuildProjectRoleDefaultPolicyD41FB7B8` | AWS::IAM::Policy | image build plumbing: artifacts module (stream B) |
| AgentCore | `MultiAgentCoreAgent0ECRRepository132C6262` | AWS::ECR::Repository | image build plumbing: artifacts module (stream B) |
| AgentCore | `MultiAgentCoreAgent0ObservabilityConfigAD0485F4` | AWS::Lambda::Function | image build plumbing: artifacts module (stream B) |
| AgentCore | `MultiAgentCoreAgent0ObservabilityConfigRole40D37DB0` | AWS::IAM::Role | image build plumbing: artifacts module (stream B) |
| AgentCore | `MultiAgentCoreAgent0RuntimeObservability717BE7EA` | AWS::CloudFormation::CustomResource | image build plumbing: artifacts module (stream B) |
| AgentCore | `MultiAgentCoreAgent0RuntimeRefreshC422A19A` | AWS::CloudFormation::CustomResource | image build plumbing: artifacts module (stream B) |
| AgentCore | `MultiAgentCoreAgent0RuntimeRefresherAFCA1337` | AWS::Lambda::Function | image build plumbing: artifacts module (stream B) |
| AgentCore | `MultiAgentCoreAgent0RuntimeRefresherServiceRole8926A5D2` | AWS::IAM::Role | image build plumbing: artifacts module (stream B) |
| AgentCore | `MultiAgentCoreAgent0RuntimeRefresherServiceRoleDefaultPolicy05E89625` | AWS::IAM::Policy | image build plumbing: artifacts module (stream B) |
| AgentCore | `MultiAgentCoreAgent1BuildCompletionHandler7343773A` | AWS::Lambda::Function | image build plumbing: artifacts module (stream B) |
| AgentCore | `MultiAgentCoreAgent1BuildCompletionHandlerServiceRole2A2B96E1` | AWS::IAM::Role | image build plumbing: artifacts module (stream B) |
| AgentCore | `MultiAgentCoreAgent1BuildCompletionRule92AB5ADB` | AWS::Events::Rule | image build plumbing: artifacts module (stream B) |
| AgentCore | `MultiAgentCoreAgent1BuildCompletionRuleAllowEventRuleMSAIAgentCoreStackMultiAgentCoreAgent1BuildCompletionHandler2044B1955E39F9C9` | AWS::Lambda::Permission | image build plumbing: artifacts module (stream B) |
| AgentCore | `MultiAgentCoreAgent1BuildTriggerAC9DD2A5` | AWS::CloudFormation::CustomResource | image build plumbing: artifacts module (stream B) |
| AgentCore | `MultiAgentCoreAgent1BuildTriggerFunctionA7D5A4E3` | AWS::Lambda::Function | image build plumbing: artifacts module (stream B) |
| AgentCore | `MultiAgentCoreAgent1BuildTriggerFunctionServiceRoleD0AD43F1` | AWS::IAM::Role | image build plumbing: artifacts module (stream B) |
| AgentCore | `MultiAgentCoreAgent1BuildTriggerFunctionServiceRoleDefaultPolicy28E36AB3` | AWS::IAM::Policy | image build plumbing: artifacts module (stream B) |
| AgentCore | `MultiAgentCoreAgent1BuildWaitConditionE87ADB72` | AWS::CloudFormation::WaitCondition | image build plumbing: artifacts module (stream B) |
| AgentCore | `MultiAgentCoreAgent1BuildWaitHandle7C164B8A` | AWS::CloudFormation::WaitConditionHandle | image build plumbing: artifacts module (stream B) |
| AgentCore | `MultiAgentCoreAgent1CodeBuildProject97F1E67A` | AWS::CodeBuild::Project | image build plumbing: artifacts module (stream B) |
| AgentCore | `MultiAgentCoreAgent1CodeBuildProjectRole554CF555` | AWS::IAM::Role | image build plumbing: artifacts module (stream B) |
| AgentCore | `MultiAgentCoreAgent1CodeBuildProjectRoleDefaultPolicyF4DE2181` | AWS::IAM::Policy | image build plumbing: artifacts module (stream B) |
| AgentCore | `MultiAgentCoreAgent1ECRRepository85005D41` | AWS::ECR::Repository | image build plumbing: artifacts module (stream B) |
| AgentCore | `MultiAgentCoreAgent1ObservabilityConfig03C49EC7` | AWS::Lambda::Function | image build plumbing: artifacts module (stream B) |
| AgentCore | `MultiAgentCoreAgent1ObservabilityConfigRoleD747C9BF` | AWS::IAM::Role | image build plumbing: artifacts module (stream B) |
| AgentCore | `MultiAgentCoreAgent1RuntimeObservabilityC5AB04B9` | AWS::CloudFormation::CustomResource | image build plumbing: artifacts module (stream B) |
| AgentCore | `MultiAgentCoreAgent1RuntimeRefresh53236E84` | AWS::CloudFormation::CustomResource | image build plumbing: artifacts module (stream B) |
| AgentCore | `MultiAgentCoreAgent1RuntimeRefresher1AC45211` | AWS::Lambda::Function | image build plumbing: artifacts module (stream B) |
| AgentCore | `MultiAgentCoreAgent1RuntimeRefresherServiceRole8AD3D078` | AWS::IAM::Role | image build plumbing: artifacts module (stream B) |
| AgentCore | `MultiAgentCoreAgent1RuntimeRefresherServiceRoleDefaultPolicy75D16C74` | AWS::IAM::Policy | image build plumbing: artifacts module (stream B) |
| AgentCore | `MultiAgentCoreAgent2BuildCompletionHandlerE1D0888C` | AWS::Lambda::Function | image build plumbing: artifacts module (stream B) |
| AgentCore | `MultiAgentCoreAgent2BuildCompletionHandlerServiceRoleAC8581DB` | AWS::IAM::Role | image build plumbing: artifacts module (stream B) |
| AgentCore | `MultiAgentCoreAgent2BuildCompletionRule3F7B63CB` | AWS::Events::Rule | image build plumbing: artifacts module (stream B) |
| AgentCore | `MultiAgentCoreAgent2BuildCompletionRuleAllowEventRuleMSAIAgentCoreStackMultiAgentCoreAgent2BuildCompletionHandler668DB70913A36CDC` | AWS::Lambda::Permission | image build plumbing: artifacts module (stream B) |
| AgentCore | `MultiAgentCoreAgent2BuildTrigger865425F9` | AWS::CloudFormation::CustomResource | image build plumbing: artifacts module (stream B) |
| AgentCore | `MultiAgentCoreAgent2BuildTriggerFunctionDA8AC424` | AWS::Lambda::Function | image build plumbing: artifacts module (stream B) |
| AgentCore | `MultiAgentCoreAgent2BuildTriggerFunctionServiceRole082D7CC8` | AWS::IAM::Role | image build plumbing: artifacts module (stream B) |
| AgentCore | `MultiAgentCoreAgent2BuildTriggerFunctionServiceRoleDefaultPolicyDCE4BE69` | AWS::IAM::Policy | image build plumbing: artifacts module (stream B) |
| AgentCore | `MultiAgentCoreAgent2BuildWaitConditionBB097EB9` | AWS::CloudFormation::WaitCondition | image build plumbing: artifacts module (stream B) |
| AgentCore | `MultiAgentCoreAgent2BuildWaitHandle41D27C99` | AWS::CloudFormation::WaitConditionHandle | image build plumbing: artifacts module (stream B) |
| AgentCore | `MultiAgentCoreAgent2CodeBuildProjectA547BB25` | AWS::CodeBuild::Project | image build plumbing: artifacts module (stream B) |
| AgentCore | `MultiAgentCoreAgent2CodeBuildProjectRole15959642` | AWS::IAM::Role | image build plumbing: artifacts module (stream B) |
| AgentCore | `MultiAgentCoreAgent2CodeBuildProjectRoleDefaultPolicyF9E0626E` | AWS::IAM::Policy | image build plumbing: artifacts module (stream B) |
| AgentCore | `MultiAgentCoreAgent2ECRRepository0D1FA6D6` | AWS::ECR::Repository | image build plumbing: artifacts module (stream B) |
| AgentCore | `MultiAgentCoreAgent2ObservabilityConfigB134C068` | AWS::Lambda::Function | image build plumbing: artifacts module (stream B) |
| AgentCore | `MultiAgentCoreAgent2ObservabilityConfigRole1C2FE5A3` | AWS::IAM::Role | image build plumbing: artifacts module (stream B) |
| AgentCore | `MultiAgentCoreAgent2RuntimeObservabilityAD98D50B` | AWS::CloudFormation::CustomResource | image build plumbing: artifacts module (stream B) |
| AgentCore | `MultiAgentCoreAgent2RuntimeRefreshEB4BCDEC` | AWS::CloudFormation::CustomResource | image build plumbing: artifacts module (stream B) |
| AgentCore | `MultiAgentCoreAgent2RuntimeRefresherDEFA5D71` | AWS::Lambda::Function | image build plumbing: artifacts module (stream B) |
| AgentCore | `MultiAgentCoreAgent2RuntimeRefresherServiceRole22790CF1` | AWS::IAM::Role | image build plumbing: artifacts module (stream B) |
| AgentCore | `MultiAgentCoreAgent2RuntimeRefresherServiceRoleDefaultPolicyA6BC5494` | AWS::IAM::Policy | image build plumbing: artifacts module (stream B) |
| Core | `CustomCDKBucketDeployment8693BB64968944B69AAFB0CC9EB8756C81C01536` | AWS::Lambda::Function | CDK plumbing: aws_s3_object.lottie_template |
| Core | `CustomCDKBucketDeployment8693BB64968944B69AAFB0CC9EB8756CServiceRole89A01265` | AWS::IAM::Role | CDK plumbing: aws_s3_object.lottie_template |
| Core | `CustomCDKBucketDeployment8693BB64968944B69AAFB0CC9EB8756CServiceRoleDefaultPolicy88902FDF` | AWS::IAM::Policy | CDK plumbing: aws_s3_object.lottie_template |
| Core | `CustomS3AutoDeleteObjectsCustomResourceProviderHandler9D90184F` | AWS::Lambda::Function | CDK plumbing: force_destroy |
| Core | `CustomS3AutoDeleteObjectsCustomResourceProviderRole3B1BD092` | AWS::IAM::Role | CDK plumbing: force_destroy |
| SagaFeeds | `AbcFeedsSourceBucketNotificationsHandlerPolicy1F0CF162` | AWS::IAM::Policy | CDK plumbing: aws_s3_bucket_notification |
| SagaFeeds | `BucketNotificationsHandler050a0587b7544547bf325f094a3db8347ECC3691` | AWS::Lambda::Function | CDK plumbing: aws_s3_bucket_notification |
| SagaFeeds | `BucketNotificationsHandler050a0587b7544547bf325f094a3db834RoleB6FB88EC` | AWS::IAM::Role | CDK plumbing: aws_s3_bucket_notification |
| SagaFeeds | `FoxFeedsSourceBucketNotificationsHandlerPolicyAA9CFDC9` | AWS::IAM::Policy | CDK plumbing: aws_s3_bucket_notification |
