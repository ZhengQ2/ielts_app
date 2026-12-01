# British Council mainland China One Skill Retake venues

The **Scan British Council China One Skill Retake centres** workflow runs on Tuesdays
at 05:00 UTC and can also be started manually. It reads the official
[China IELTS venue table](https://www.chinaielts.org/book-ielts/one-skill-retake)
and compares full-test candidates with the active worldwide directory.

- A computer-test centre must match one current mainland British Council centre with
  a full IELTS computer test, the reviewed IELTS.org identity and the expected address.
  The match adds an OSR badge to the existing centre. If it is missing, the venue is
  listed for OSR only. A reviewed historical match supplies the pre-removal English name.
- A district or new-area venue is matched by its Chinese name and parent city in
  the [AreaCity administrative dataset](../packages/ingest/data/README.md). The scanner
  formats the place's Pinyin and adds **District** or **New Area**. A university venue
  uses the institution's official English name. These venues appear in the directory's
  OSR search with the operator's published Chinese address.
- Unrecognized district and university labels are flagged in the Actions
  log and in the `china-osr-scan` artifact. On `main`, the workflow publishes even when
  the snapshot is unchanged. A separate reporting job fails after publication finishes.
  When British Council explicitly sends readers to WeChat for venue addresses and dates,
  the scanner reports that change and republishes the last verified snapshot. A failed fetch
  or unexpected venue-table format stops the scan before publication.

Run `npm run scan:china-osr` to check against the current directory and write a
report to `.artifacts/china-osr-scan.json`. Add `-- --write` to update the snapshot.
Use `-- --html /path/to/saved-page.html` to reproduce a scan against a saved page.

Update the reviewed full-test matches and official university names in
[`packages/ingest/src/china-osr.ts`](../packages/ingest/src/china-osr.ts).
The site loads the independent snapshot from
[`packages/core/data/china-osr.json`](../packages/core/data/china-osr.json) for both
the static directory feed and centre details.
