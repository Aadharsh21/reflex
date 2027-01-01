/** Result of a shell command. */
export interface ShResult {
    /** The exact Bash command that ran (after interpolation and quoting). */
    command: string;
    stdout: string;
    stderr: string;
    exitCode: number;
    /** True when the command was not executed (dry run, or an external effect during verify). */
    stubbed?: boolean;
}
/**
 * Locate the Bash that recorded commands should run under. Claude Code runs its Bash tool
 * through Git Bash on Windows, so replay does the same. WSL's `System32\bash.exe` is never used:
 * it runs commands in a different OS.
 */
export declare function findBash(env?: NodeJS.ProcessEnv, platform?: NodeJS.Platform): string | null;
/** Turn an interpolated value into Bash source: one quoted word, or several for arrays. */
export declare function toShellWords(value: unknown): string;
/** Build a command string from a tagged template: literal parts verbatim, values quoted. */
export declare function buildCommand(strings: TemplateStringsArray | readonly string[], values: unknown[]): string;
export interface ExecOptions {
    cwd: string;
    env?: Record<string, string | undefined>;
    timeoutMs?: number;
    input?: string;
}
/**
 * How to start Bash so that it reads the command exactly as it is written here. Windows hands a
 * program one line of text, which each program splits itself: Node writes `\\` for programs that
 * keep it, but Git Bash reads it as one `\`. That changed values, and undid the escapes that keep
 * them from running as code. So for Git Bash, every backslash and double quote gets a backslash.
 */
export declare function bashArgs(bash: string, command: string, platform?: NodeJS.Platform): {
    args: string[];
    options: {
        argv0?: string;
        windowsVerbatimArguments?: true;
    };
};
/** Run a Bash command and collect its output. Never rejects for a non-zero exit code. */
export declare function execBash(command: string, opts: ExecOptions): Promise<ShResult>;
/** Synchronous variant for tiny probes (doctor, git helpers in tests). */
export declare function execBashSync(command: string, cwd: string): ShResult;
/**
 * Locate PowerShell: PowerShell 7 (`pwsh`) when installed, otherwise Windows PowerShell 5.1,
 * the same preference Claude Code's PowerShell tool has. Override with REFLEX_POWERSHELL.
 */
export declare function findPowerShell(env?: NodeJS.ProcessEnv, platform?: NodeJS.Platform): string | null;
/** Turn an interpolated value into PowerShell source: one quoted argument, or several for arrays. */
export declare function toPowerShellWords(value: unknown): string;
export declare function buildPowerShell(strings: TemplateStringsArray | readonly string[], values: unknown[]): string;
/**
 * Run a PowerShell command. It is passed base64-encoded (no quoting surprises), output is
 * UTF-8, and the exit code is the last native program's code, or 1 after a terminating error.
 */
export declare function execPowerShell(command: string, opts: ExecOptions): Promise<ShResult>;
