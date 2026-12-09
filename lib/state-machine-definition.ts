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
//
// A placeholder with "type": "number" in substitutions.json stands for a JSON
// number. The file writes it as a string ("${Name}") so it stays valid JSON;
// the quotes are dropped here, so the substituted value renders as a number.
export function stateMachineDefinition(key: string): stepfunctions.DefinitionBody {
  const dir = path.join(__dirname, '..', 'state-machines');
  const substitutions = JSON.parse(fs.readFileSync(path.join(dir, 'substitutions.json'), 'utf8'));
  let text = JSON.stringify(JSON.parse(fs.readFileSync(path.join(dir, `${key}.asl.json`), 'utf8')));
  for (const [name, ref] of Object.entries<{ type?: string }>(substitutions[key] ?? {})) {
    if (ref.type === 'number') text = text.split(`"\${${name}}"`).join(`\${${name}}`);
  }
  return stepfunctions.DefinitionBody.fromString(text);
}
