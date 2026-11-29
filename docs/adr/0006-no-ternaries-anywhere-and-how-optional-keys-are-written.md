# No ternaries anywhere, and how optional keys are written

2026-11-28. Follows 0002 now that its conversion is done (#306 to #313). Widens the docs site's scope in 0005.

0002 turned `noTernary` on with a list of areas still to convert. Seven PRs removed all 2,089 ternaries, and #313 deleted the list. `noTernary` is now an error in every file Biome checks, including `docs/site/`, which 0005 had limited to the line rule. Only `docs/design/` is exempt: it holds archived design material, not code anyone maintains.

The conversions settled one pattern that 0002 did not name. An object key that is present only sometimes is written as a spread of a boolean:

```ts
...(account !== undefined && { account })
```

Spreading `false` adds no keys, so this matches the `cond ? { k } : {}` it replaces. The condition must be a real boolean (a comparison or `Boolean(x)`), not a value that might be `0` or `""`. When more than one condition decides a key, a small named function reads better.

In server-rendered React in `docs/site`, `{cond && <X />}` puts `false` into the page payload where a ternary put `null`. There, a plain function that returns the element or `null`, called inline, keeps the output the same.
