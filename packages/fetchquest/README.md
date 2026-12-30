# @jadestudios/fetchquest

HTTP requests for talking to services you do not control. Built on Node's `fetch`, with no dependencies.

- Only contacts hosts on an allowlist, and checks every redirect against it
- Time limits, response size limits, and retries for temporary failures
- `firstSuccess` runs a list of strategies until one works, and explains why the others did not

```js
import { firstSuccess, getJson } from '@jadestudios/fetchquest';

const read = (host) => ({
	name: host,
	run: (signal) => getJson(`https://${host}/data.json`, { allowedHosts: [host], signal }),
});
const { value, name, failed } = await firstSuccess([read('a.example.com'), read('b.example.com')]);
```

Requires Node.js 26 or newer.
