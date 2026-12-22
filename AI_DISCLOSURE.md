# AI disclosure

This page explains how AI tools are used to build AlvaOS and what that means for you as a
user or contributor.

## How the code was written

AlvaOS is a personal project, and AI coding assistants are used extensively. A large share of
the code, commit messages and documentation may be generated or drafted with AI tools. It is
directed, reviewed, tested and adjusted by a human before it is included.

The project maintainer decides what AlvaOS should do and takes responsibility for every change
that is merged. AI is a tool, not an author. Copyright and the GPL apply to the project as
described in [LICENSE](LICENSE) and in the [README](README.md#license).

## What this means for you

- **Review it like any other code.** AI-generated code can contain subtle bugs or security
  issues. The project has not had a formal security audit. If you find a problem, please report
  it.
- **Test before relying on it.** AlvaOS is beta software and may still change. Keep backups,
  especially for storage and backup data.
- **Use the project as experimental.** Hardware and environment coverage is limited. Features
  that have not been tested on your setup should be validated with disposable or spare systems
  where possible.

## The built-in AI assistant is separate

AlvaOS Chat is an optional feature. It can send the information you choose to a local or cloud
AI provider configured by the person managing the NAS. This is a runtime application feature,
not a description of how the project was developed. See [docs/PRIVACY.md](docs/PRIVACY.md) for
what the app sends.

## AI-assisted contributions

AI-assisted contributions are welcome, as long as they meet the normal standards for every
contribution:

1. **Say so when it matters.** In the pull request, mention when a large part of a change was
   drafted by AI and roughly what tool or workflow was used.
2. **Understand what you submit.** You must be able to explain every change and answer questions
   about it. Do not submit code you have not read.
3. **Test it.** Run the relevant checks and test the change in the running application. Follow
   [docs/TESTING.md](docs/TESTING.md) for hardware-dependent behavior.
4. **You are responsible.** By submitting, you confirm that you have the right to contribute the
   code under GPLv3 and that it does not copy code under an incompatible licence.

Low-effort, unreviewed AI output, including mass-generated pull requests, issues or comments,
may be closed.
