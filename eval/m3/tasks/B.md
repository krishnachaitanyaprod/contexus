In the web client (apps/client), the lists of pages on the home screen and the favorites page should show each
page the same way: the page title as a link, and under it one dimmed line of details.

- Recent changes (`components/common/recent-changes.tsx`): the line under the title is the last editor's full
  name, then " · ", then the formatted update date, for example "Amara Chen · 2026-11-18". The name is a link to
  that person's page, `/people/<their id>`. This holds for the signed-in user too: their full name, not "You",
  and no avatar or initials. When the last editor is not known the line is the date alone. Each entry stays a
  table row, and the title is the first link in its row.
- "Created by me" and the favorites lists (home and the favorites page) use the same entry layout. Favorites
  say when the page was starred, with a new translation key "Starred {{time}}".
- Use one shared component for the entry instead of repeating the markup.
