---
name: write-spec
description: Write specs as GitHub issues for this repository, using its issue template and recording which issues block each other. Use when the user asks to create an issue, write a spec, turn an idea or milestone into issues, or split work into ordered issues.
---

# Write a spec

Turn a request into one or more GitHub issues that someone can implement without further explanation.

## 1. Gather context

- Read `PROJECT_SCOPE.md`, the relevant `MILESTONE_*.md` files and the code the change affects.
- Look for duplicates and related work with `gh issue list --state all --search "<keywords>"`. If an issue already covers the request, tell the user instead of creating another one.
- Ask the user when the scope is ambiguous. Do not invent product decisions.

## 2. Split the work and find the order

- Create one issue per change that can be delivered and verified on its own.
- Issue A blocks issue B only when B cannot be implemented or verified until A is done. Sharing a theme or a preferred order is not a blocking relationship.
- Check open issues for blocking relationships too, and make sure there is no cycle.

## 3. Write each issue

Write in English, with a short imperative title. Follow the body of `.github/ISSUE_TEMPLATE/spec.md` without its front matter. Keep its three sections, in order, and replace the placeholder items:

- **Goal**: the outcome for the household or the maintainer, not the implementation.
- **Success criteria**: observable results that can be checked, with concrete values where possible. Include the tests to add.
- **Additional Context**: existing behavior, relevant files, constraints and what is out of scope. When there are dependencies, add `Blocked by #N` or `Blocks #N` items, each with the reason.

The repository is public. Leave out personal data, secrets and household details. Report a security vulnerability to the user instead of opening an issue.

## 4. Create the issues

If the user explicitly asked to create these issues, create them. If you are proposing the work yourself, show the drafts and wait for approval.

Create blocking issues first so their numbers exist. Write each body to a temporary file outside the repository, then run:

```sh
gh issue create --title "<title>" --body-file <file> --label enhancement --blocked-by <numbers>
```

Omit `--blocked-by` when nothing blocks the issue. Use `bug` or `documentation` instead of `enhancement` when it fits better.

Once all the numbers are known, add the `Blocks #N` items to the blocking issues with `gh issue edit <number> --body-file <file>`. For issues that already exist, add the relationship with `gh issue edit <number> --add-blocked-by <numbers>`.

## 5. Verify and report

Check each issue with `gh issue view <number> --json title,body,url,blockedBy,blocking`. The relationships recorded by GitHub must match the text in the bodies.

Give the user the links, the implementation order, and the issues that can be done in parallel.
