import { ZeroVisualReporter } from './playwright-reporter.js';
import type { ZeroVisualConfig } from '../core/schema.js';

/**
 * Options accepted by the documented Playwright tuple form:
 * `reporter: [['zerovisual/reporter', { targetProvider: 'anthropic', padding: 32 }]]`
 */
export type ZeroVisualReporterOptions = Partial<ZeroVisualConfig>;

export { ZeroVisualReporter };

// Playwright resolves a custom reporter through the module's default export.
export default ZeroVisualReporter;
