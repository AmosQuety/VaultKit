// Monorepo setup: let Metro see packages/shared and the hoisted pnpm store.
const { getDefaultConfig } = require('expo/metro-config');
const path = require('path');

const projectRoot = __dirname;
const workspaceRoot = path.resolve(projectRoot, '../..');
const config = getDefaultConfig(projectRoot);

config.watchFolders = [workspaceRoot];
config.resolver.nodeModulesPaths = [path.resolve(projectRoot, 'node_modules'), path.resolve(workspaceRoot, 'node_modules')];
config.resolver.extraNodeModules = { '@vaultkit/shared': path.resolve(workspaceRoot, 'packages/shared/src') };
config.resolver.unstable_enableSymlinks = true;
// Look in this app's node_modules first, then the root, so every package shares one React.
config.resolver.disableHierarchicalLookup = true;

// The web app uses React 18.3 at the workspace root; the app must bundle exactly one React
// (Expo SDK 51 pins 18.2). Resolve these packages from this app's own node_modules.
const fs = require('fs');
const singletons = ['react', 'react-dom', 'react-native-web'];
const appModules = path.join(projectRoot, 'node_modules') + path.sep;
const appCopy = (filePath) => {
  if (filePath.startsWith(appModules) && !filePath.slice(appModules.length).includes(`node_modules${path.sep}`)) return null;
  const marker = `node_modules${path.sep}`;
  const at = filePath.lastIndexOf(marker);
  if (at < 0) return null;
  const rel = filePath.slice(at + marker.length);
  if (!singletons.some((s) => rel.startsWith(s + path.sep))) return null;
  const local = appModules + rel;
  return local !== filePath && fs.existsSync(local) ? local : null;
};
config.resolver.resolveRequest = (context, moduleName, platform) => {
  const result = context.resolveRequest(context, moduleName, platform);
  // Anything that resolved to another copy of a singleton is moved to the app's copy.
  if (result.type === 'sourceFile') {
    const local = appCopy(result.filePath);
    if (local) return { ...result, filePath: local };
  }
  return result;
};

module.exports = config;
