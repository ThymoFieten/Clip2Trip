/** npm run test-model: tests your AI model on the map's two jobs, reading reels and planning trips (bench/main.ts). */
import { testModel } from '../bench/main.js';

process.exit(await testModel(process.argv.slice(2)));
