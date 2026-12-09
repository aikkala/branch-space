// Imported first by branch-space.js, before the modules that read where Branch Space keeps its things (projects.js
// works out STATE_DIR from BRANCH_SPACE_HOME as it loads): `--home <folder>` puts that folder in BRANCH_SPACE_HOME,
// for them and for the server the command starts. See server/home.js.
import { applyHomeOption } from '../server/home.js';

applyHomeOption(process.argv.slice(2));
