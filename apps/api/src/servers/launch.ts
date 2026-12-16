/**
 * How the JVM is told what to run. Plain servers run a JAR; Forge and NeoForge (1.17+) are started from an argument
 * file their installer writes under libraries/ (the same file their own run.sh uses).
 */
export const ARGFILE = /^libraries\/[A-Za-z0-9._+\/-]{1,200}\/(?:unix|win)_args\.txt$/;

export function isArgFile(file: string): boolean { return ARGFILE.test(file) && !file.split('/').some((p) => p === '..' || p === ''); }

export function launchArgs(file: string): string[] { return isArgFile(file) ? [`@${file}`] : ['-jar', file]; }
