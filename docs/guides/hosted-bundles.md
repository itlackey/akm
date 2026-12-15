# Git bundles for managed hosts

On a fresh host with no working directory or configured default, the first successful Git add selects the checkout as `defaultBundle` and indexes it. No temporary `AKM_BUNDLE_DIR` is needed. A configured default or an existing working directory takes precedence. Git bundles are read-only unless the host requests write access.

```ts
import { bundles, sensitive } from "akm-cli/workspace";

await bundles.add({ source: "https://example.org/team/project.git", name: "project", writable: true });
```

Keep host metadata outside the checkout. A trusted host can supply a literal map for a child process without writing an env file.

```ts
const bindings = sensitive.resolveEnvironment({
  env: ["project//env/app"],
  literal: { DISPLAY_NAME: 'Alice "${secrets/name}"' },
});
```

The optional authored env refs resolve in order, including their asset and secret references. A missing ref fails the operation. Literal keys override the resulting values in memory and preserve quotes and reference-like text exactly. Pass the returned map directly into the child's environment. It may contain secret values, so keep it out of logs and client responses.
