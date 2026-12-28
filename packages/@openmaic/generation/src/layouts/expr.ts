/**
 * A small, safe reader for the formulas a slide's figures are drawn from.
 *
 * The model describes a graph as text, such as `(x^2 - 1) / (x - 1)` or
 * `x < 1 ? x/2 + 1/2 : x/2 + 5/2`, and this turns it into a function of x.
 * Nothing in the text is ever run as code: it is parsed into a tree of the
 * operations below and evaluated by walking that tree.
 *
 * Grammar, loosest first:
 *   conditional := or ('?' conditional ':' conditional)?
 *   or          := and ('||' and)*
 *   and         := compare ('&&' compare)*
 *   compare     := sum (('<' | '<=' | '>' | '>=' | '==' | '!=') sum)?
 *   sum         := product (('+' | '-') product)*
 *   product     := unary (('*' | '/') unary | implicit)*
 *   unary       := ('-' | '+') unary | power
 *   power       := call ('^' unary)?         (right to left)
 *   call        := name '(' conditional (',' conditional)* ')' | atom
 *   atom        := number | 'x' | constant | '(' conditional ')' | '|' conditional '|'
 */

export type Node =
  | { kind: 'num'; value: number }
  | { kind: 'var' }
  | { kind: 'neg'; arg: Node }
  | { kind: 'bin'; op: '+' | '-' | '*' | '/' | '^'; left: Node; right: Node }
  | { kind: 'cmp'; op: '<' | '<=' | '>' | '>=' | '==' | '!='; left: Node; right: Node }
  | { kind: 'logic'; op: '&&' | '||'; left: Node; right: Node }
  | { kind: 'if'; test: Node; then: Node; else: Node }
  | { kind: 'call'; name: FunctionName; args: Node[] };

const FUNCTIONS = {
  sin: [1, Math.sin],
  cos: [1, Math.cos],
  tan: [1, Math.tan],
  asin: [1, Math.asin],
  acos: [1, Math.acos],
  atan: [1, Math.atan],
  sinh: [1, Math.sinh],
  cosh: [1, Math.cosh],
  tanh: [1, Math.tanh],
  exp: [1, Math.exp],
  ln: [1, Math.log],
  log: [1, Math.log10],
  log2: [1, Math.log2],
  sqrt: [1, Math.sqrt],
  cbrt: [1, Math.cbrt],
  abs: [1, Math.abs],
  floor: [1, Math.floor],
  ceil: [1, Math.ceil],
  round: [1, Math.round],
  sign: [1, Math.sign],
  min: [2, Math.min],
  max: [2, Math.max],
} as const satisfies Record<string, readonly [number, (...args: number[]) => number]>;

export type FunctionName = keyof typeof FUNCTIONS;

const CONSTANTS: Record<string, number> = { pi: Math.PI, e: Math.E, π: Math.PI };

/** The longest formula read, so a pasted essay can't become a parse job. */
export const MAX_FORMULA_LENGTH = 300;
/** The deepest nesting allowed, so evaluation can't overflow the stack. */
const MAX_DEPTH = 40;

export class FormulaError extends Error {
  readonly formula: string;
  constructor(message: string, formula: string) {
    super(`${message} in formula "${formula}"`);
    this.name = 'FormulaError';
    this.formula = formula;
  }
}

type Token = { t: 'num'; v: number } | { t: 'name'; v: string } | { t: 'op'; v: string };

function tokenize(src: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) {
      i += 1;
      continue;
    }
    const num = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(src.slice(i));
    if (num) {
      tokens.push({ t: 'num', v: Number(num[0]) });
      i += num[0].length;
      continue;
    }
    const name = /^(?:[A-Za-z_][A-Za-z_0-9]*|π)/.exec(src.slice(i));
    if (name) {
      tokens.push({ t: 'name', v: name[0] });
      i += name[0].length;
      continue;
    }
    const op = /^(?:<=|>=|==|!=|&&|\|\||\*\*|[-+*/^()<>?:,|·×−])/.exec(src.slice(i));
    if (op) {
      // Typographic signs a model may copy from the slide text.
      const v =
        op[0] === '**' ? '^' : op[0] === '·' || op[0] === '×' ? '*' : op[0] === '−' ? '-' : op[0];
      tokens.push({ t: 'op', v });
      i += op[0].length;
      continue;
    }
    throw new FormulaError(`Unexpected "${c}"`, src);
  }
  return tokens;
}

/** Parse a formula of x into a tree. Throws FormulaError when it can't. */
export function parseFormula(src: string): Node {
  const text = String(src ?? '').trim();
  if (!text) throw new FormulaError('Empty formula', text);
  if (text.length > MAX_FORMULA_LENGTH)
    throw new FormulaError('Formula too long', text.slice(0, 40));
  const tokens = tokenize(text);
  let pos = 0;
  let depth = 0;

  const peek = () => tokens[pos];
  const isOp = (v: string) => peek()?.t === 'op' && peek()!.v === v;
  const expect = (v: string) => {
    if (!isOp(v)) throw new FormulaError(`Expected "${v}"`, text);
    pos += 1;
  };
  const enter = () => {
    depth += 1;
    if (depth > MAX_DEPTH) throw new FormulaError('Formula nested too deeply', text);
  };
  const leave = () => {
    depth -= 1;
  };

  function conditional(): Node {
    enter();
    const test = or();
    let node = test;
    if (isOp('?')) {
      pos += 1;
      const then = conditional();
      expect(':');
      node = { kind: 'if', test, then, else: conditional() };
    }
    leave();
    return node;
  }
  function or(): Node {
    let node = and();
    while (isOp('||')) {
      pos += 1;
      node = { kind: 'logic', op: '||', left: node, right: and() };
    }
    return node;
  }
  function and(): Node {
    let node = compare();
    while (isOp('&&')) {
      pos += 1;
      node = { kind: 'logic', op: '&&', left: node, right: compare() };
    }
    return node;
  }
  function compare(): Node {
    const left = sum();
    const tok = peek();
    if (tok?.t === 'op' && ['<', '<=', '>', '>=', '==', '!='].includes(tok.v)) {
      pos += 1;
      return { kind: 'cmp', op: tok.v as '<', left, right: sum() };
    }
    return left;
  }
  function sum(): Node {
    let node = product();
    while (isOp('+') || isOp('-')) {
      const op = peek()!.v as '+' | '-';
      pos += 1;
      node = { kind: 'bin', op, left: node, right: product() };
    }
    return node;
  }
  function startsAtom(): boolean {
    const tok = peek();
    if (!tok) return false;
    if (tok.t === 'num' || tok.t === 'name') return true;
    return tok.t === 'op' && tok.v === '(';
  }
  function product(): Node {
    let node = unary();
    for (;;) {
      if (isOp('*') || isOp('/')) {
        const op = peek()!.v as '*' | '/';
        pos += 1;
        node = { kind: 'bin', op, left: node, right: unary() };
      } else if (startsAtom()) {
        // Implicit product: 2x, 3(x+1), x sin(x).
        node = { kind: 'bin', op: '*', left: node, right: power() };
      } else {
        return node;
      }
    }
  }
  function unary(): Node {
    if (isOp('-')) {
      pos += 1;
      enter();
      const arg = unary();
      leave();
      return { kind: 'neg', arg };
    }
    if (isOp('+')) {
      pos += 1;
      return unary();
    }
    return power();
  }
  function power(): Node {
    const base = call();
    if (isOp('^')) {
      pos += 1;
      enter();
      const exponent = unary();
      leave();
      return { kind: 'bin', op: '^', left: base, right: exponent };
    }
    return base;
  }
  function call(): Node {
    const tok = peek();
    if (tok?.t === 'name' && Object.hasOwn(FUNCTIONS, tok.v)) {
      const name = tok.v as FunctionName;
      pos += 1;
      expect('(');
      const args = [conditional()];
      while (isOp(',')) {
        pos += 1;
        args.push(conditional());
      }
      expect(')');
      const arity = FUNCTIONS[name][0];
      if (args.length !== arity) {
        throw new FormulaError(`${name} takes ${arity} argument${arity === 1 ? '' : 's'}`, text);
      }
      return { kind: 'call', name, args };
    }
    return atom();
  }
  function atom(): Node {
    const tok = peek();
    if (!tok) throw new FormulaError('Formula ends too early', text);
    if (tok.t === 'num') {
      pos += 1;
      return { kind: 'num', value: tok.v };
    }
    if (tok.t === 'name') {
      pos += 1;
      if (tok.v === 'x') return { kind: 'var' };
      if (Object.hasOwn(CONSTANTS, tok.v)) return { kind: 'num', value: CONSTANTS[tok.v] };
      throw new FormulaError(`Unknown name "${tok.v}"`, text);
    }
    if (tok.v === '(') {
      pos += 1;
      const node = conditional();
      expect(')');
      return node;
    }
    if (tok.v === '|') {
      pos += 1;
      const node = conditional();
      expect('|');
      return { kind: 'call', name: 'abs', args: [node] };
    }
    throw new FormulaError(`Unexpected "${tok.v}"`, text);
  }

  const tree = conditional();
  if (pos < tokens.length) throw new FormulaError(`Unexpected "${tokens[pos].v}"`, text);
  return tree;
}

function evaluate(node: Node, x: number): number {
  switch (node.kind) {
    case 'num':
      return node.value;
    case 'var':
      return x;
    case 'neg':
      return -evaluate(node.arg, x);
    case 'bin': {
      const a = evaluate(node.left, x);
      const b = evaluate(node.right, x);
      switch (node.op) {
        case '+':
          return a + b;
        case '-':
          return a - b;
        case '*':
          return a * b;
        case '/':
          return a / b;
        case '^':
          // A negative base with an odd-root exponent such as 1/3: the real root.
          if (a < 0 && !Number.isInteger(b)) {
            const inv = 1 / b;
            if (Number.isInteger(inv) && Math.abs(inv) % 2 === 1) return -(Math.abs(a) ** b);
          }
          return a ** b;
      }
      break;
    }
    case 'cmp': {
      const a = evaluate(node.left, x);
      const b = evaluate(node.right, x);
      const yes =
        node.op === '<'
          ? a < b
          : node.op === '<='
            ? a <= b
            : node.op === '>'
              ? a > b
              : node.op === '>='
                ? a >= b
                : node.op === '=='
                  ? a === b
                  : a !== b;
      return yes ? 1 : 0;
    }
    case 'logic': {
      const a = evaluate(node.left, x) !== 0;
      if (node.op === '&&') return a && evaluate(node.right, x) !== 0 ? 1 : 0;
      return a || evaluate(node.right, x) !== 0 ? 1 : 0;
    }
    case 'if':
      return evaluate(node.test, x) !== 0 ? evaluate(node.then, x) : evaluate(node.else, x);
    case 'call': {
      const fn = FUNCTIONS[node.name][1] as (...args: number[]) => number;
      return fn(...node.args.map((arg) => evaluate(arg, x)));
    }
  }
  return Number.NaN;
}

/** A function of x read from a formula. Non-finite results come back as NaN. */
export function compileFormula(src: string): (x: number) => number {
  const tree = parseFormula(src);
  return (x: number) => {
    const y = evaluate(tree, x);
    return Number.isFinite(y) ? y : Number.NaN;
  };
}

/** The error a formula gives, or null when it reads. */
export function formulaError(src: string): string | null {
  try {
    parseFormula(src);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}
