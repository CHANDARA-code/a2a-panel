const fs = require('node:fs/promises');
const path = require('node:path');

const marketFile = path.resolve(__dirname, '../../../plugins/market.json');

module.exports = function marketPlugin() {
  return {
    name: 'a2a-market',
    getPathsToWatch: () => [marketFile],
    async loadContent() {
      return JSON.parse(await fs.readFile(marketFile, 'utf8')).plugins;
    },
    async contentLoaded({ content, actions }) {
      actions.setGlobalData({ plugins: content.map(({ id, name, summary, version, author, art, accent }) => ({ id, name, summary, version, author, art, accent })) });
      const list = await actions.createData('plugins.json', JSON.stringify(content));
      actions.addRoute({ path: '/plugins', component: '@site/src/market/Gallery.js', exact: true, modules: { plugins: list } });
      for (const plugin of content) {
        const data = await actions.createData(`plugin-${plugin.id}.json`, JSON.stringify(plugin));
        actions.addRoute({ path: `/plugins/${plugin.id}`, component: '@site/src/market/PluginPage.js', exact: true, modules: { plugin: data } });
      }
    }
  };
};
