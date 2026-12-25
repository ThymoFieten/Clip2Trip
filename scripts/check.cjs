// Runs before `npm run setup`, `try`, `test-model` and `start`. Plain old JavaScript on purpose: it has to work on any Node version and
// without `npm install`, because it is what tells people about those two.
var fs = require('fs');
var path = require('path');

function problem(version, root) {
  if (Number(version.split('.')[0]) < 22) return 'Clip2Trip needs Node 22 or newer; this is Node ' + version + '.\nInstall it from https://nodejs.org, open a new terminal and try again.';
  if (!fs.existsSync(path.join(root, 'node_modules', 'tsx', 'package.json'))) return 'Clip2Trip\'s packages are not installed yet. Run this first, in the folder ' + root + ':\n\n  npm install';
  return null;
}
module.exports = problem;

if (require.main === module) {
  var text = problem(process.versions.node, path.join(__dirname, '..'));
  if (text) {
    console.error('\n' + text + '\n');
    process.exit(1);
  }
}
