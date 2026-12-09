import * as fs from 'fs';
import * as path from 'path';
import * as stepfunctions from 'aws-cdk-lib/aws-stepfunctions';

// Every state machine definition lives in state-machines/<key>.asl.json, with
// ${Placeholder} references that the stack fills in through
// definitionSubstitutions. The Terraform module renders the same files, and
// state-machines/substitutions.json says what each placeholder refers to.
//
// The file is minified and inlined as DefinitionString. DefinitionBody.fromFile
// would upload it as an S3 asset instead and needs the bootstrap bucket at
// deploy time. A definition that is not a fromChainable graph also gets no
// automatic IAM grants, so each stack grants its state machine role what the
// definition calls.
export function stateMachineDefinition(key: string): stepfunctions.DefinitionBody {
  const file = path.join(__dirname, '..', 'state-machines', `${key}.asl.json`);
  return stepfunctions.DefinitionBody.fromString(JSON.stringify(JSON.parse(fs.readFileSync(file, 'utf8'))));
}
