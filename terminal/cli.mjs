// Starts the helper from the command line (npm run terminal, or the packaged command). The helper itself is host.mjs. This is a
// separate file so that nothing has to guess whether host.mjs was started or only imported: npm runs a packaged command through a
// link, and that defeats such a guess.
import { main } from './host.mjs';

main();
