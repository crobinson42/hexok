import type * as TypeScript from 'typescript';

export type TypeScriptApi = typeof TypeScript;

export type ImportFact = {
  readonly specifier: string;
  readonly typeOnly: boolean;
  readonly line: number;
  /** Local names the import binds. */
  readonly names: readonly string[];
  /** The names those have in the file they come from. */
  readonly importedNames: readonly string[];
};

export type ClassFact = {
  readonly name: string;
  readonly line: number;
  /** `UseCase` in `extends UseCase('posts.save')`. */
  readonly factory: string | undefined;
  /** The first argument of that call, when it is a string. */
  readonly token: string | undefined;
  /** `execute` is written as a class field. */
  readonly executeIsField: boolean;
};

export type FunctionFact = {
  readonly name: string;
  readonly line: number;
  /** Type names its parameters refer to, through type aliases in the same file. */
  readonly parameterTypes: ReadonlySet<string>;
};

export type ExportFact = {
  readonly name: string;
  readonly kind: 'class' | 'function';
  readonly line: number;
};

/** What the rules need to know of one file. */
export type SourceFacts = {
  readonly imports: readonly ImportFact[];
  readonly classes: readonly ClassFact[];
  /** Functions declared at the top level. */
  readonly functions: readonly FunctionFact[];
  readonly exports: readonly ExportFact[];
  /** Top-level types something can call: a class, a function type, or a type with a method. */
  readonly callableTypes: ReadonlySet<string>;
  /** Lines that read `process.env`. */
  readonly envReads: readonly number[];
};

export function readSourceFacts(
  ts: TypeScriptApi,
  path: string,
  text: string,
): SourceFacts {
  const source = ts.createSourceFile(
    path,
    text,
    ts.ScriptTarget.Latest,
    true,
    path.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const lineOf = (node: TypeScript.Node) =>
    source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
  const imports: ImportFact[] = [];
  const envReads: number[] = [];

  const visit = (node: TypeScript.Node): void => {
    const found = readImport(ts, node);
    if (found !== undefined) imports.push({ ...found, line: lineOf(node) });
    if (readsEnvironment(ts, node)) envReads.push(lineOf(node));
    ts.forEachChild(node, visit);
  };
  visit(source);

  const exportedNames = namesInExportLists(ts, source);
  const aliases = new Map<string, TypeScript.Node>();
  for (const statement of source.statements) {
    if (
      ts.isTypeAliasDeclaration(statement) ||
      ts.isInterfaceDeclaration(statement)
    ) {
      aliases.set(statement.name.text, statement);
    }
  }

  const classes: ClassFact[] = [];
  const functions: FunctionFact[] = [];
  const exports = new Map<string, ExportFact>();
  for (const statement of source.statements) {
    for (const declared of declarationsIn(ts, statement)) {
      const { name, node } = declared;
      const line = lineOf(node);
      const isClass = ts.isClassLike(node);
      if (isClass) classes.push({ name, line, ...readClass(ts, node) });
      else {
        functions.push({
          name,
          line,
          parameterTypes: typeNamesOf(ts, node.parameters, aliases),
        });
      }
      if (hasExportKeyword(ts, statement) || exportedNames.has(name)) {
        exports.set(name, { name, kind: isClass ? 'class' : 'function', line });
      }
    }
  }
  return {
    imports,
    classes,
    functions,
    exports: [...exports.values()],
    callableTypes: new Set([
      ...classes.map(({ name }) => name),
      ...[...aliases]
        .filter(([, declared]) => isCallable(ts, declared))
        .map(([name]) => name),
    ]),
    envReads,
  };
}

function readImport(
  ts: TypeScriptApi,
  node: TypeScript.Node,
): Omit<ImportFact, 'line'> | undefined {
  if (
    ts.isImportDeclaration(node) &&
    ts.isStringLiteral(node.moduleSpecifier)
  ) {
    const clause = node.importClause;
    const bindings = clause?.namedBindings;
    const elements =
      bindings !== undefined && ts.isNamedImports(bindings)
        ? bindings.elements
        : [];
    const names = elements.map((element) => element.name.text);
    if (clause?.name !== undefined) names.push(clause.name.text);
    if (bindings !== undefined && ts.isNamespaceImport(bindings)) {
      names.push(bindings.name.text);
    }
    const everyNameIsType =
      elements.length > 0 &&
      elements.length === names.length &&
      elements.every((element) => element.isTypeOnly);
    return {
      specifier: node.moduleSpecifier.text,
      typeOnly: clause?.isTypeOnly === true || everyNameIsType,
      names,
      importedNames: elements.map(
        (element) => (element.propertyName ?? element.name).text,
      ),
    };
  }
  if (
    ts.isExportDeclaration(node) &&
    node.moduleSpecifier !== undefined &&
    ts.isStringLiteral(node.moduleSpecifier)
  ) {
    return {
      specifier: node.moduleSpecifier.text,
      typeOnly: node.isTypeOnly,
      names: [],
      importedNames: [],
    };
  }
  if (
    ts.isCallExpression(node) &&
    node.expression.kind === ts.SyntaxKind.ImportKeyword
  ) {
    const [target] = node.arguments;
    if (target === undefined || !ts.isStringLiteralLike(target))
      return undefined;
    return {
      specifier: target.text,
      typeOnly: false,
      names: [],
      importedNames: [],
    };
  }
  // `import('./post.js').Post` in a type.
  if (
    ts.isImportTypeNode(node) &&
    ts.isLiteralTypeNode(node.argument) &&
    ts.isStringLiteral(node.argument.literal)
  ) {
    return {
      specifier: node.argument.literal.text,
      typeOnly: true,
      names: [],
      importedNames: [],
    };
  }
  return undefined;
}

/** `process.env`, `process['env']`, or `{ env } = process`. */
function readsEnvironment(ts: TypeScriptApi, node: TypeScript.Node): boolean {
  const isProcess = (value: TypeScript.Node | undefined) =>
    value !== undefined && ts.isIdentifier(value) && value.text === 'process';
  if (ts.isPropertyAccessExpression(node)) {
    return isProcess(node.expression) && node.name.text === 'env';
  }
  if (ts.isElementAccessExpression(node)) {
    return (
      isProcess(node.expression) &&
      ts.isStringLiteralLike(node.argumentExpression) &&
      node.argumentExpression.text === 'env'
    );
  }
  return (
    ts.isVariableDeclaration(node) &&
    isProcess(node.initializer) &&
    ts.isObjectBindingPattern(node.name) &&
    node.name.elements.some(
      (element) =>
        (element.propertyName ?? element.name).getText(node.getSourceFile()) ===
        'env',
    )
  );
}

/** A plain record a port returns has no method, so it is not a port. */
function isCallable(ts: TypeScriptApi, node: TypeScript.Node): boolean {
  if (ts.isTypeAliasDeclaration(node)) return isCallable(ts, node.type);
  if (ts.isInterfaceDeclaration(node) || ts.isTypeLiteralNode(node)) {
    return node.members.some(
      (member) =>
        ts.isMethodSignature(member) ||
        ts.isCallSignatureDeclaration(member) ||
        (ts.isPropertySignature(member) &&
          member.type !== undefined &&
          ts.isFunctionTypeNode(member.type)),
    );
  }
  if (ts.isIntersectionTypeNode(node)) {
    return node.types.some((type) => isCallable(ts, type));
  }
  return ts.isFunctionTypeNode(node);
}

function namesInExportLists(
  ts: TypeScriptApi,
  source: TypeScript.SourceFile,
): Set<string> {
  const names = new Set<string>();
  for (const statement of source.statements) {
    if (
      ts.isExportDeclaration(statement) &&
      statement.moduleSpecifier === undefined &&
      statement.exportClause !== undefined &&
      ts.isNamedExports(statement.exportClause)
    ) {
      for (const element of statement.exportClause.elements) {
        names.add((element.propertyName ?? element.name).text);
      }
    }
  }
  return names;
}

type Declared = {
  readonly name: string;
  readonly node:
    | TypeScript.ClassLikeDeclaration
    | TypeScript.FunctionDeclaration
    | TypeScript.FunctionExpression
    | TypeScript.ArrowFunction;
};

/** Classes and functions a top-level statement declares, `const` ones included. */
function declarationsIn(
  ts: TypeScriptApi,
  statement: TypeScript.Statement,
): Declared[] {
  if (ts.isClassDeclaration(statement) || ts.isFunctionDeclaration(statement)) {
    return [{ name: statement.name?.text ?? 'default', node: statement }];
  }
  if (!ts.isVariableStatement(statement)) return [];
  const declared: Declared[] = [];
  for (const { name, initializer } of statement.declarationList.declarations) {
    if (!ts.isIdentifier(name) || initializer === undefined) continue;
    if (
      ts.isArrowFunction(initializer) ||
      ts.isFunctionExpression(initializer) ||
      ts.isClassExpression(initializer)
    ) {
      declared.push({ name: name.text, node: initializer });
    }
  }
  return declared;
}

function hasExportKeyword(
  ts: TypeScriptApi,
  statement: TypeScript.Statement,
): boolean {
  return (
    ts.canHaveModifiers(statement) &&
    (ts.getModifiers(statement) ?? []).some(
      ({ kind }) => kind === ts.SyntaxKind.ExportKeyword,
    )
  );
}

function readClass(
  ts: TypeScriptApi,
  node: TypeScript.ClassLikeDeclaration,
): Pick<ClassFact, 'factory' | 'token' | 'executeIsField'> {
  const parent = node.heritageClauses?.find(
    ({ token }) => token === ts.SyntaxKind.ExtendsKeyword,
  )?.types[0]?.expression;
  const call =
    parent !== undefined && ts.isCallExpression(parent) ? parent : undefined;
  const factory =
    call !== undefined && ts.isIdentifier(call.expression)
      ? call.expression.text
      : undefined;
  const first = call?.arguments[0];
  return {
    factory,
    token:
      first !== undefined && ts.isStringLiteralLike(first)
        ? first.text
        : undefined,
    executeIsField: node.members.some(
      (member) =>
        ts.isPropertyDeclaration(member) &&
        ts.isIdentifier(member.name) &&
        member.name.text === 'execute' &&
        member.initializer !== undefined,
    ),
  };
}

function typeNamesOf(
  ts: TypeScriptApi,
  parameters: readonly TypeScript.ParameterDeclaration[],
  aliases: ReadonlyMap<string, TypeScript.Node>,
): Set<string> {
  const names = new Set<string>();
  const visit = (node: TypeScript.Node): void => {
    if (ts.isTypeReferenceNode(node) && ts.isIdentifier(node.typeName)) {
      const name = node.typeName.text;
      if (!names.has(name)) {
        names.add(name);
        const alias = aliases.get(name);
        if (alias !== undefined) visit(alias);
      }
    }
    ts.forEachChild(node, visit);
  };
  for (const { type } of parameters) if (type !== undefined) visit(type);
  return names;
}
