import { defineCommand, runMain } from 'citty';
import { regressionCommand } from './commands/regression.js';
import { designQaCommand } from './commands/design-qa.js';
import { optimizeCommand } from './commands/optimize.js';
import { estimateCommand } from './commands/estimate.js';
import { findUnknownOptionTokens, type ScannableArgs } from './unknown-args.js';
import { cliVersion } from './version.js';

export const mainCommand = defineCommand({
  meta: {
    name: 'zerovisual',
    version: cliVersion,
    description: 'Zero-API-key visual regression, UI design QA, and model-aware image optimizer'
  },
  subCommands: {
    regression: regressionCommand,
    'design-qa': designQaCommand,
    optimize: optimizeCommand,
    estimate: estimateCommand
  }
});

const rawArgs = process.argv.slice(2);
const isOptimizeDirect = process.argv[1]?.endsWith('zerovisual-optimize');

// citty parses non-strictly: unrecognized --option tokens are silently stored
// and never reach the command (see unknown-args.ts). Mirror citty's own
// dispatch slicing (subcommand = first non-dash token) to pick the command
// whose args to validate against, then warn on stderr before runMain for both
// dispatch branches: the `zerovisual-optimize` direct alias and the main entry.
type SelectedCommand = { args?: unknown; meta?: { name?: string } };
const subCommandIndex = rawArgs.findIndex(arg => !arg.startsWith('-'));
const selectedCommand: SelectedCommand | undefined = isOptimizeDirect
  ? (optimizeCommand as unknown as SelectedCommand)
  : subCommandIndex >= 0
    ? (mainCommand.subCommands as unknown as Record<string, SelectedCommand | undefined>)[rawArgs[subCommandIndex]]
    : undefined;

if (selectedCommand) {
  const commandName = isOptimizeDirect
    ? 'zerovisual-optimize'
    : `zerovisual ${selectedCommand.meta?.name ?? ''}`.trim();
  const argDefs = (selectedCommand.args ?? {}) as ScannableArgs;
  for (const token of findUnknownOptionTokens(rawArgs, argDefs)) {
    console.warn(
      `[ZeroVisual] Unknown option --${token} for \`${commandName}\` was ignored. Run \`${commandName} --help\` to list valid options.`
    );
  }
}

if (isOptimizeDirect) {
  runMain(optimizeCommand);
} else {
  runMain(mainCommand);
}
