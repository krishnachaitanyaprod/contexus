The Ordering service publishes an integration event each time an order changes status (submitted, awaiting
validation, stock confirmed, paid, shipped, cancelled). For privacy, and to name things as the rest of the
system does, these six events must change:

- The buyer's display name (`BuyerName`) is no longer sent.
- The buyer's identity is sent as `BuyerId` instead of `BuyerIdentityGuid` (same value).

Make the change in Ordering. The system is made of several services, each in its own repository; anything that
depends on these events has to keep working. Change what you can reach on this machine, and list in your report
every place in a repository you cannot reach that has to change, as exactly as you can (repository, type or
file, what to change).
