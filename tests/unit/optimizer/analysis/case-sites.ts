import type { SourceFile } from "typescript/ast";

import { analyze } from "../../../../src/plugin/optimizer/analysis/analyze.js";
import { PackageRoots } from "../../../../src/plugin/optimizer/analysis/roots.js";
import type { Op, Site } from "../../../../src/plugin/optimizer/facts.js";
import type { NodeTable } from "../../../../src/plugin/optimizer/nodes.js";
import {
  caseFile,
  caseFiles,
  closeProject,
  type OpenProject,
  openProject,
  projectPath,
  runtimeProject,
  SHARED_ARCHETYPE_FILES,
} from "../project.js";

/** The case files of a {@link CaseSites} project. */
interface CaseFiles {
  /** The op whose sites the tests read. */
  readonly op: Op;
  /** The slash-separated path prefix of every case file. */
  readonly stem: string;
  /** Text written at the start of every case file. */
  readonly prelude: string;
  /** The case sources, one file each. */
  readonly sources: readonly string[];
  /** Other files the cases import, keyed by slash-separated path. */
  readonly modules: Readonly<Record<string, string>>;
}

/** The sites of one op in a case file. */
interface AnalyzedCase {
  readonly file: SourceFile;
  readonly sites: readonly Site[];
  /** The table the node IDs of `sites` index. */
  readonly table: NodeTable;
}

/**
 * One project holding a case file per source, beside the runtime and the shared components and
 * archetypes. A test file opens it once and analyzes every case through its one session.
 */
export class CaseSites {
  readonly #project: OpenProject;
  readonly #cases: CaseFiles;

  private constructor(project: OpenProject, cases: CaseFiles) {
    this.#project = project;
    this.#cases = cases;
  }

  /** Writes the project of `cases` and opens its session. */
  static async open(cases: CaseFiles): Promise<CaseSites> {
    const project = await openProject(
      runtimeProject({
        ...SHARED_ARCHETYPE_FILES,
        ...cases.modules,
        ...caseFiles(cases.stem, cases.sources, cases.prelude),
      }),
    );
    return new CaseSites(project, cases);
  }

  /** The project directory. */
  get root(): string {
    return this.#project.root;
  }

  /** Closes the session and deletes the project. */
  async close(): Promise<void> {
    await closeProject(this.#project.session);
  }

  /** Analyzes the case file holding `source` and gives its sites of the project's op. */
  async analyze(source: string): Promise<AnalyzedCase> {
    const { op, stem, sources } = this.#cases;
    const { root, view } = this.#project;
    const file = await view.sourceFile(projectPath(root, caseFile(stem, sources.indexOf(source))));
    const { sites, table } = await analyze(view.checker, file, new PackageRoots());
    return { file, sites: sites.filter((site) => site.op === op), table };
  }
}
