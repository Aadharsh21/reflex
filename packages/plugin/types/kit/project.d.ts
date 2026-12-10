/**
 * Find how a project formats, lints, type-checks, tests and builds itself, across ecosystems,
 * by reading its manifests. The project's own scripts win (they encode its choices); tools are
 * used directly only when they are configured or listed as dependencies, so nothing is
 * downloaded. Make and just targets are the last resort.
 */
export type Task = 'format' | 'format-check' | 'lint' | 'lint-fix' | 'typecheck' | 'test' | 'build' | 'install';
export interface ProjectCommand {
    task: Task;
    ecosystem: string;
    /** Short name for reports: "eslint", "pytest", "npm run lint". */
    label: string;
    command: string;
    /** Where the command came from: the project's own scripts, a detected tool, or a task runner. */
    via: 'script' | 'tool' | 'runner';
    /** The tool succeeds even when it finds problems, and lists them instead (gofmt -l). */
    failWhenOutput?: {
        ignore?: string;
    };
}
export interface ProjectInfo {
    ecosystems: string[];
    packageManager: string | null;
    commands: ProjectCommand[];
}
/** File access the detector needs (a script passes its `fs`). Paths are relative. */
export interface FileProbe {
    exists(path: string): Promise<boolean>;
    read(path: string): Promise<string>;
    list(path: string): Promise<{
        name: string;
        isDirectory: boolean;
    }[]>;
}
/** Targets of a Makefile or justfile that match a task name. */
export declare function runnerTargets(text: string, kind: 'make' | 'just'): string[];
/** Everything the project knows how to do, per task, in the order a check should run them. */
export declare function detectProject(io: FileProbe, platform?: string): Promise<ProjectInfo>;
export declare function commandsFor(info: ProjectInfo, task: Task): ProjectCommand[];
/** Output that means the tool is not installed (as opposed to finding problems). */
export declare function looksMissing(output: string, exitCode: number): boolean;
