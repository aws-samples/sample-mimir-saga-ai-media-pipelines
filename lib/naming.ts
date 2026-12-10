import { Construct } from 'constructs';

export const DEFAULT_PRODUCT_NAME = 'Mimir Saga AI';

// PascalCase is built the way the pipeline buildspec builds PASCAL_CASE (the
// root of /<PascalCase>/DeploymentConfig/parameters): capitalize each word,
// join, keep letters and digits. "Mimir Saga Reframer" -> "MimirSagaReframer".
export const toPascalCase = (name: string): string =>
  name.trim().split(/\s+/).map(w => w.charAt(0).toUpperCase() + w.slice(1)).join('').replace(/[^a-zA-Z0-9]/g, '');

export const createNamingConventions = (name: string) => {
  const cleaned = name.trim().replace(/\s+/g, ' ');
  return {
    displayName: cleaned,
    pascalCase: toPascalCase(cleaned),
    kebabCase: cleaned.toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, ''),
    // Acronym: keep all letters of already-uppercase words (e.g. "AI"), otherwise
    // take the first letter. "Mimir Saga AI" -> "MSAI", "Media Resource Manager" -> "MRM".
    acronym: cleaned
      .split(' ')
      .map(word => (word === word.toUpperCase() ? word : word.charAt(0).toUpperCase()))
      .join(''),
  };
};

// Prefix for AgentCore runtime and memory names, which allow only letters,
// digits and '_' and must start with a letter: the lowercase acronym ("msai").
// Terraform uses replace(name_prefix, "-", "_") the same way.
export const agentCoreNamePrefix = (acronym: string): string => {
  const p = acronym.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!/^[a-z][a-z0-9]*$/.test(p)) {
    throw new Error(`ProductName acronym "${acronym}" must start with a letter to name AgentCore resources`);
  }
  return p;
};

// An AgentCore runtime or memory name: at most 48 characters.
export const agentCoreName = (prefix: string, name: string): string => {
  const n = `${prefix}_${name.replace(/-/g, '_')}`;
  if (n.length > 48) throw new Error(`AgentCore name "${n}" is longer than 48 characters; use a shorter ProductName`);
  return n;
};

// Root of every SSM parameter the app creates or reads, e.g. "/MimirSagaAI",
// so two deployments with different ProductNames can share an account.
// Terraform's ssm_prefix plays the same role.
export const ssmRoot = (scope: Construct): string =>
  `/${toPascalCase(scope.node.tryGetContext('productName') || DEFAULT_PRODUCT_NAME)}`;
