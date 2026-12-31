# Principles

What to choose between two good options. When two apply, the higher one wins.

## Another approach over a shaky one
- When: A feature has been built but its implementation looks flaky.
- Choose: Close it without merging and look for another way to get the feature.
- Over: Merging it with known gaps or patching the same approach.
- Cost: The work already done is dropped and the feature waits.

## Merge sound work as it is
- When: A finished pull request has a known limit, a dropped test or an extra change outside its scope.
- Choose: Merge it as it is.
- Over: Another round of work to remove the limit, restore the test or split the change.
- Cost: The limit or the lost coverage stays, and one pull request mixes several changes.

## Change the schema when a feature needs it
- When: A feature needs the database to store something new or differently.
- Choose: Accept a migration and merge the feature.
- Over: Holding the feature back to leave the stored data unchanged.
- Cost: Each migration is one more stored change to maintain, back up and keep safe across releases.
