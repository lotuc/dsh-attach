## Summary

<!-- What changed and why. -->

## Design review

For session-organizer changes, answer the review checklist in
`plugins/session-organizer/DESIGN.md`:

- [ ] Tag/prefs/state rules changed only in `src/shared/document.js`, with a test.
- [ ] Fetch/cache/write changes live in `src/client/store.js` and respect `writable`.
- [ ] Filtering/attention/board changes live in `derive.js`, with tests.
- [ ] New routes use `src/shared/routes.js` and update the Transport table.
- [ ] Subagent counting changed only in `src/client/derive.js` (`buildAgentCounts`).
- [ ] Interface comments and DESIGN moved with the change.
- [ ] `pnpm check:client` passes when the Client source changed.

Remove this section when the change does not touch the plugin.
