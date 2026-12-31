# Mac App Store

## What only you can do first

1. Join the [Apple Developer Program](https://developer.apple.com/programs/enroll/) (paid, yearly). A free team cannot upload.
2. Accept the agreements in [App Store Connect](https://appstoreconnect.apple.com) under Business.
3. Create the app there: macOS, bundle id `com.victorqueiroz.annotate`, SKU `annotate-mac`. The name has to be free in the whole store. If "Annotate" is taken, try "Annotate: Check Your Data".
4. Put [PRIVACY.md](../PRIVACY.md) on a public address.

## Then

```bash
TEAM=ABCDE12345 app/archive.sh
```

It builds the archive in `app/build` and checks it. Open the archive in Xcode's Organizer, choose Distribute App, then App Store Connect. Xcode makes the certificates. Add the texts and pictures below, choose the build, and submit it for review. Raise `CURRENT_PROJECT_VERSION` in `project.yml` for every upload.

## Texts

**Subtitle** (30 characters at most): Judge data, measure models

**Promotional text:** Let a model on your Mac label your data, check a small sample yourself, and see how far to trust it.

**Description:**

Annotate asks you questions about your own data and keeps your annotations beside it, in plain files.

Open a folder with texts, pictures, recordings or video clips. Annotate with one click or one key, and the next task is already there. Nothing has to be saved, and an annotation can be taken back.

LET A MODEL HELP, AND MEASURE IT
A model that runs on your Mac can label everything first. You then check a sample without seeing what it said. The report shows how often the model is right, where you disagree, and corrected numbers with a 95% margin.

MADE FOR LARGE COLLECTIONS
Go through a million tasks as easily as through ten. Tasks can stay in S3 or Git LFS, and Annotate downloads only those you open.

YOURS
No account, no tracking, no cloud of ours. Files stay in your folder. Keys are kept in your Keychain. If you want, your phone can annotate the same jobs over your own network.

Jobs are small JSON files that you or your scripts write. A sample is included.

**Keywords** (100 characters at most): annotation,label,dataset,machine learning,llm,evaluation,audit,review,json,s3,lfs,research

**Category:** Developer Tools. **Age rating:** 4+. **Price:** your choice. **App privacy:** Data Not Collected. **Encryption:** only what macOS provides, already declared in Info.plist.

**Copyright:** 2026, and your name.

**Pictures:** [1](store/1-report.png), [2](store/2-mark.png), [3](store/3-pictures.png), [4](store/4-million.png), all 2560 × 1600 with invented data.

## Notes for the review

> No account is needed. On the first screen, click "Try the Sample" and annotate the three tasks of the first job. To see a model at work, choose Task > Label with a Model, then Task > Check a Model. This needs Apple Intelligence to be turned on.
>
> The app contains Node.js, which runs the app's own JavaScript from inside the bundle. It downloads no code. It needs the JIT entitlement for that.
>
> The server entitlement is for the connection between the app's window and its own backend on this Mac, and for "Open on Phone", which is off until the person turns it on.

## What could be refused

- **2.5.2, code from outside:** the bundled JavaScript never changes after signing, and modules as storage are turned off in the app.
- **4.2, too little function:** the window is native. The web page is only for the phone.
- **2.5.1, private functions:** Node looks up three by name. `embed-backend.sh` renames them, and `archive.sh` checks it.
