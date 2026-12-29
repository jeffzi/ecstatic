import { describe, expect, it } from "vitest";

import {
  type BailDiagnostic,
  bailDiagnostics,
  type FileBail,
  reasonInfo,
} from "../../../src/plugin/optimizer/diagnostics.js";
import {
  type Op,
  type Position,
  type Reason,
  REASONS,
} from "../../../src/plugin/optimizer/facts.js";
import type { Bail } from "../../../src/plugin/optimizer/plan.js";

/** The position in `file` at `offset`, on `line` and `column`. */
function at(file: string, offset: number, line: number, column: number): Position {
  return { file, offset, line, column };
}

/** The bail of the `op` call at `pos` for `reason`. */
function bailAt(op: Op, reason: Reason, pos: Position): Bail {
  return { call: pos.offset, op, reason, pos };
}

/** The INTERNAL bail of the each call at `pos`, carrying `detail`. */
function internalAt(pos: Position, detail: string): Bail {
  return { ...bailAt("each", "INTERNAL", pos), detail };
}

/** The parts of a diagnostic beside its message, for the bail for `reason` at `pos`. */
function reportedAt(
  pos: Position,
  category: BailDiagnostic["category"],
  reason: Reason,
): Omit<BailDiagnostic, "message"> {
  const { code } = reasonInfo(reason);
  if (code === undefined) throw new Error(`${reason} is silent`);
  return { file: pos.file, category, code, start: pos.offset, line: pos.line, column: pos.column };
}

/** `diagnostics` without their messages. */
function withoutMessages(
  diagnostics: readonly BailDiagnostic[],
): Omit<BailDiagnostic, "message">[] {
  return diagnostics.map(({ message: _message, ...rest }) => rest);
}

describe("reasonInfo", () => {
  it("gives no two reasons the same code", () => {
    const codes = REASONS.flatMap((reason) => reasonInfo(reason).code ?? []);

    expect(new Set(codes).size).toBe(codes.length);
  });
});

describe("bailDiagnostics", () => {
  const shape = at("main.ts", 14, 3, 5);
  const async = at("main.ts", 68, 7, 13);
  const internal = at("main.ts", 117, 11, 4);
  const bails: readonly Bail[] = [
    bailAt("each", "SHAPE_UNRESOLVED", shape),
    bailAt("each", "CALLBACK_ASYNC", async),
    internalAt(internal, "nil storage"),
  ];

  it.each([{ strict: true }, { strict: false }])(
    "never reports a silent bail when strict is $strict",
    ({ strict }) => {
      const diagnostics = bailDiagnostics([bailAt("has", "NOT_STATEMENT", shape)], strict);

      expect(diagnostics).toStrictEqual([]);
    },
  );

  describe("when strict", () => {
    it("reports strict, warning, and internal bails as errors", () => {
      const diagnostics = bailDiagnostics(bails, true);

      expect(withoutMessages(diagnostics)).toStrictEqual([
        reportedAt(shape, "error", "SHAPE_UNRESOLVED"),
        reportedAt(async, "error", "CALLBACK_ASYNC"),
        reportedAt(internal, "error", "INTERNAL"),
      ]);
    });

    it("names the op, the strict mode, and the reason's hint", () => {
      const { hint } = reasonInfo("SHAPE_UNRESOLVED");

      const diagnostics = bailDiagnostics([bailAt("query", "SHAPE_UNRESOLVED", shape)], true);

      expect(diagnostics.map((d) => d.message)).toStrictEqual([
        expect.stringMatching(/\bquery\(\).*\(strict mode\)/u),
      ]);
      expect(diagnostics[0]?.message.endsWith(`. ${hint}`)).toBe(true);
    });

    it("ends the message of a reason with no hint at the strict mode", () => {
      const diagnostics = bailDiagnostics([bailAt("query", "STORAGES_DYNAMIC", shape)], true);

      expect(diagnostics.map((d) => d.message)).toStrictEqual([
        expect.stringMatching(/\(strict mode\)\.$/u),
      ]);
    });

    it("starts an internal bail's message without its position", () => {
      const diagnostics = bailDiagnostics([internalAt(internal, "nil storage")], true);

      expect(diagnostics.map((d) => d.message)).toStrictEqual([
        expect.stringMatching(/^ecstatic: /u),
      ]);
    });

    it("keeps replacement patterns in an internal detail verbatim", () => {
      const detail = "cannot read $& of $' or $1";

      const diagnostics = bailDiagnostics([internalAt(internal, detail)], true);

      expect(diagnostics.map((d) => d.message)).toStrictEqual([expect.stringContaining(detail)]);
    });
  });

  describe("when lenient", () => {
    it("reports the warning bail and the internal bail as warnings", () => {
      const diagnostics = bailDiagnostics(bails, false);

      expect(withoutMessages(diagnostics)).toStrictEqual([
        reportedAt(async, "warning", "CALLBACK_ASYNC"),
        reportedAt(internal, "warning", "INTERNAL"),
      ]);
    });

    it("starts only an internal bail's message with its position", () => {
      const diagnostics = bailDiagnostics(bails, false);

      expect(diagnostics.map((d) => d.message)).toStrictEqual([
        expect.stringMatching(/^ecstatic: /u),
        expect.stringMatching(/^main\.ts:11:4: ecstatic: /u),
      ]);
    });

    it("names no strict mode", () => {
      const diagnostics = bailDiagnostics([bailAt("each", "CALLBACK_ASYNC", async)], false);

      expect(diagnostics.map((d) => d.message)).toStrictEqual([
        expect.not.stringContaining("strict"),
      ]);
    });

    it("reports a file bail as a warning naming only the file", () => {
      const start = at("main.ts", 0, 1, 1);
      const bail: FileBail = { reason: "INTERNAL", pos: start, detail: "nil table" };

      const diagnostics = bailDiagnostics([bail], false);

      expect(diagnostics).toStrictEqual([
        {
          ...reportedAt(start, "warning", "INTERNAL"),
          message: expect.stringMatching(/^ecstatic: main\.ts .*`nil table`/u),
        },
      ]);
    });
  });

  describe("when bails are out of order", () => {
    it("orders them by file name in UTF-16 code unit order, then offset", () => {
      const aFirstLine = at("a.ts", 12, 1, 13);
      const aThirdLine = at("a.ts", 40, 3, 5);
      const bLineStart = at("B.ts", 25, 2, 4);
      const bLineEnd = at("B.ts", 30, 2, 9);
      const unordered = [bLineEnd, aThirdLine, bLineStart, aFirstLine].map((pos) =>
        bailAt("each", "CALLBACK_ASYNC", pos),
      );

      const diagnostics = bailDiagnostics(unordered, false);

      expect(diagnostics.map(({ file, start }) => ({ file, start }))).toStrictEqual([
        { file: "B.ts", start: 25 },
        { file: "B.ts", start: 30 },
        { file: "a.ts", start: 12 },
        { file: "a.ts", start: 40 },
      ]);
    });
  });
});
