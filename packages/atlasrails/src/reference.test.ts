import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const root = join(__dirname, '..');
const reference = readFileSync(join(root, 'REFERENCE.md'), 'utf8');
const parse = (file: string) => ts.createSourceFile(file, readFileSync(join(root, file), 'utf8'), ts.ScriptTarget.ES2022, true);
const mentioned = (name: string) => new RegExp(`\\b${name}\\b`).test(reference);

/** Functions, classes and constants a file exports. Types are left out: their fields are checked below. */
function exportedValues(file: string): string[] {
  const names: string[] = [];
  for (const node of parse(file).statements) {
    if (ts.isExportDeclaration(node) && !node.isTypeOnly && node.exportClause && ts.isNamedExports(node.exportClause)) {
      names.push(...node.exportClause.elements.filter((e) => !e.isTypeOnly).map((e) => e.name.text));
    } else if (ts.canHaveModifiers(node) && ts.getModifiers(node)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) {
      if ((ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) && node.name) names.push(node.name.text);
      if (ts.isVariableStatement(node)) names.push(...node.declarationList.declarations.map((d) => d.name.getText()));
    }
  }
  return names;
}

/** Every field of an interface, and of the members of a union type. */
function fields(file: string, type: string): string[] {
  const names: string[] = [];
  const visit = (node: ts.Node): void => {
    if ((ts.isPropertySignature(node) || ts.isMethodSignature(node)) && node.name) names.push(node.name.getText());
    ts.forEachChild(node, visit);
  };
  const found = parse(file).statements.find((s) => (ts.isInterfaceDeclaration(s) || ts.isTypeAliasDeclaration(s)) && s.name.text === type);
  if (!found) throw new Error(`${type} is not in ${file}`);
  visit(found);
  return names;
}

describe('REFERENCE.md', () => {
  it.each(['src/index.ts', 'src/channel-flow.ts', 'local.d.ts', 'fund.d.ts'])('names everything %s exports', (file) => {
    const names = exportedValues(file);
    expect(names.length).toBeGreaterThan(3);
    expect(names.filter((name) => !mentioned(name))).toEqual([]);
  });

  it.each([
    ['src/setup-agent.ts', ['AgentServices', 'AgentLimits', 'SetupAgentOptions', 'AgentPayment', 'Agent']],
    ['src/signer-agent.ts', ['SignerAgentOptions', 'SignerAgent']],
    ['src/funder.ts', ['MandatePayment', 'WalletSigner']],
    ['src/mandate-program.ts', ['CreateMandateCall', 'RevokeMandateCall', 'AnchorRootCall', 'MandateInstructionResult']],
    ['local.d.ts', ['LocalServicesOptions', 'LocalServices']],
    ['src/sdk-types.ts', [
      'AtlasRailConfig', 'PayRequest', 'TransactionReview', 'AtlasErrorInfo', 'AtlasRailClient', 'DeniedPaymentResult', 'VoucherReadyResult',
      'SimulatedStageResult', 'ConfirmedSettleResult', 'PaidResult', 'NeedsTopUpResult', 'TopUpCall', 'TopUpResult', 'OpenChannelCall',
      'OpenChannelResult', 'RefundCall', 'RefundResult',
    ]],
  ] as const)('names every field of the types in %s', (file, types) => {
    const missing = types.flatMap((type) => fields(file, type).filter((name) => !mentioned(name)).map((name) => `${type}.${name}`));
    expect(missing).toEqual([]);
  });

  it('names every error code', () => {
    const codes = [...readFileSync(join(root, 'src/sdk-types.ts'), 'utf8').match(/type AtlasErrorCode =([^;]+);/)![1]!.matchAll(/'(\w+)'/g)].map((m) => m[1]!);
    expect(codes.length).toBeGreaterThan(10);
    expect(codes.filter((code) => !mentioned(code))).toEqual([]);
  });

  it('only links to headings that exist', () => {
    const slug = (heading: string) => heading.toLowerCase().replace(/[^\w\s-]/g, '').trim().replace(/\s/g, '-');
    const headings = new Set([...reference.matchAll(/^#+ (.+)$/gm)].map((m) => slug(m[1]!)));
    expect([...reference.matchAll(/\]\(#([^)]+)\)/g)].map((m) => m[1]!).filter((link) => !headings.has(link))).toEqual([]);
  });
});
