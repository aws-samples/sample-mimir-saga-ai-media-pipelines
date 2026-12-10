# Contributing Guidelines

Thank you for your interest in contributing to our project. Whether it's a bug report, new feature, correction, or additional
documentation, we greatly value feedback and contributions from our community.

Please read through this document before submitting any issues or pull requests to ensure we have all the necessary
information to effectively respond to your bug report or contribution.


## Reporting Bugs/Feature Requests

We welcome you to use the GitHub issue tracker to report bugs or suggest features.

When filing an issue, please check existing open, or recently closed, issues to make sure somebody else hasn't already
reported the issue. Please try to include as much information as you can. Details like these are incredibly useful:

* A reproducible test case or series of steps
* The version of our code being used
* Any modifications you've made relevant to the bug
* Anything unusual about your environment or deployment


## Contributing via Pull Requests
Contributions via pull requests are much appreciated. Before sending us a pull request, please ensure that:

1. You are working against the latest source on the *main* branch.
2. You check existing open, and recently merged, pull requests to make sure someone else hasn't addressed the problem already.
3. You open an issue to discuss any significant work - we would hate for your time to be wasted.

To send us a pull request, please:

1. Fork the repository.
2. Modify the source; please focus on the specific change you are contributing. If you also reformat all the code, it will be hard for us to focus on your change.
3. Ensure local tests pass.
4. Add an entry for your change under `## [Unreleased]` in [CHANGELOG.md](CHANGELOG.md), in the Added, Changed, Fixed or Security section, with a link to the pull request. If administrators must act when they upgrade, add the step under `### Upgrade steps`.
5. Commit to your fork using clear commit messages.
6. Send us a pull request, answering any default questions in the pull request interface.
7. Pay attention to any automated CI failures reported in the pull request, and stay involved in the conversation.

GitHub provides additional document on [forking a repository](https://help.github.com/articles/fork-a-repo/) and
[creating a pull request](https://help.github.com/articles/creating-a-pull-request/).

## CDK and Terraform

The sample deploys from two infrastructure definitions: the CDK app (`bin/`, `lib/`) and the Terraform modules (`terraform/modules/`). They share the application sources, so a change to these paths serves both and needs no second edit:

- `lambda/`, `agents/` and `graphics/` (function and container code, Lottie templates)
- `state-machines/*.asl.json` (Step Functions definitions; both sides fill the same `${...}` substitutions)
- `scripts/build-artifacts.sh` (the zips and images Terraform deploys)

An infrastructure change must be made in both `lib/` and `terraform/modules/pipeline/`: a new resource, an IAM action, a Lambda environment variable, memory, timeout, runtime or layer, an SSM parameter, a new state machine substitution, an API method or a new setting. If the two are meant to differ, add the item's id to `ignore` in `terraform/tests/parity-allowlist.json` with a reason in `notes`.

The **CDK/Terraform drift check** CI job catches a change made on one side only. Run it locally before you push (needs Node.js 24, `npm ci` and Terraform 1.14; no AWS credentials):

```bash
scripts/tf-drift-check.sh
scripts/tf-drift-check.sh --saga-feeds-off   # the same with enableSagaFeeds=false / enable_saga_feeds = false
scripts/tf-drift-check.sh --existing-secrets  # the same with the Mimir/Saga secrets given by ARN on both sides
scripts/tf-drift-check.sh --account-settings-off  # the same with manageAccountSettings=false / manage_account_settings = false
```

It synthesizes the CDK app with a placeholder account, plans `terraform/examples/standalone` with `terraform test` against a mocked AWS provider, and runs `scripts/tf-parity.js`. A failure names each item, for example:

```
DRIFT: 1 CDK/Terraform difference(s) outside the allowlist:
  lambda:stability-analysis-handler:env_keys: cdk=DRIFT_PROOF_FLAG,FFMPEG_PATH,... terraform=FFMPEG_PATH,...
```

It compares Lambda runtime, architecture, memory, timeout, environment variable names and layer count; IAM actions per role; SSM parameter names; state machine definitions; S3, S3 Vectors and DynamoDB resources; secrets; API Gateway methods; AgentCore runtimes and the MCP gateway target name; the workflow cost allocation tag on each of those resources, and the Bedrock application inference profiles (model and workflow tag). It does not compare environment variable values, IAM resources and conditions, which function or secret a state machine Task names (the mocked plan gives them all one ARN), API integrations and authorizers, alarms, log groups, EventBridge rules, Cognito or ECR. `terraform/README.md` describes a parity run against an applied deployment, which checks those ARNs too.


## Finding contributions to work on
Looking at the existing issues is a great way to find something to contribute on. As our projects, by default, use the default GitHub issue labels (enhancement/bug/duplicate/help wanted/invalid/question/wontfix), looking at any 'help wanted' issues is a great place to start.


## Code of Conduct
This project has adopted the [Amazon Open Source Code of Conduct](https://aws.github.io/code-of-conduct).
For more information see the [Code of Conduct FAQ](https://aws.github.io/code-of-conduct-faq) or contact
opensource-codeofconduct@amazon.com with any additional questions or comments.


## Security issue notifications
If you discover a potential security issue in this project we ask that you notify AWS/Amazon Security via our [vulnerability reporting page](http://aws.amazon.com/security/vulnerability-reporting/). Please do **not** create a public github issue.


## Licensing

See the [LICENSE](LICENSE) file for our project's licensing. We will ask you to confirm the licensing of your contribution.
