# Share a plugin

## Add it to the market

The market is the folder [`plugins/`](../plugins) in this repository.

1. Put your two files into `plugins/<id>/`.
2. Run `node scripts/build-market.js`. It checks the files and writes `plugins/market.json`.
3. Open a pull request.

The three gateway plugins are made from the files in `scripts/gateway-plugins/`. Change them there, run `node scripts/build-gateway-plugins.js`, then step 2.

Every plugin is read by a person before it is merged. Minified code is not accepted, because nobody can review it.

To use a different market, set **Plugin market** under Settings to the address of another `market.json`.
