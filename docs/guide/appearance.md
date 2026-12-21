# Language and themes

Every administrator can choose the panel's language, theme and the section a server opens on, and the owner sets the language and theme everybody sees until they choose for themselves.

## Language

**Settings → Language and appearance → Language.** The choice is saved on your account, so it follows you to every browser. Leave it on **Panel default** to use whatever the owner chose.

The panel ships in English, Spanish, French, German, Portuguese, Russian, Turkish, Persian, Arabic and Simplified Chinese. Persian and Arabic are written right to left, and the whole layout mirrors.

Please read this before you rely on it:

- **Not every screen is translated yet.** The sidebar, command palette, sign-in page, dashboard, server list, power controls, the Schedules tab and the appearance cards in Settings are. The rest of Settings (password, two-factor, sessions, tokens, backup destinations and so on) is not yet. The other server tabs (Console, Files, Plugins and so on) and the messages the API sends back (such as "A node with that name already exists") are still English. Anything without a translation shows in English; nothing breaks.
- **The translations were written without native review.** They are meant to be clear, not perfect. If a phrase reads oddly, the fix is a one-line change in the language's file (see below).
- **Dates, times and "5 minutes ago" follow your language**, using your browser's own formatting.

### Adding or fixing a language

Text lives in `apps/panel/lib/i18n/`. `en.ts` is the source. Each other language file (`es.ts`, `fr.ts`, …) translates **every** text, with the same `{placeholders}` as English. Parts of the panel that have not been moved into these files yet simply stay English.
To add a language, create a file like `es.ts`, add it to `index.ts`, and add one line to `LANGUAGES` in `packages/shared/src/appearance.ts` (set `dir: 'rtl'` for a right-to-left language). Run `npm test` in `apps/panel` to check it.

## Themes

**Settings → Language and appearance → Theme.** Eleven are included: Follow the device (switches between Dark and Light with your system), Dark, Light, Midnight, Nord, Dracula, Forest, Sunset, Solarized light, Paper and High contrast. A theme is chosen per account; **Panel default** follows the owner's choice. **Density** (comfortable or compact) is kept per browser, because a phone and a desktop usually want different ones.

The theme is applied before the page is drawn, so there is no flash of the wrong colours.

## Icons

**Settings → Icons.** Every page in the menu has its own icon and colour. Click one to change either of them.

- **The twelve named colours follow the theme:** each theme has its own shade of them, so the icons keep fitting when you switch.
- **A custom colour** (the dropper) stays exactly as you picked it in every theme.
- **Automatic** gives the icon or the colour back to the panel, and **Reset all icons** does so for the whole menu.
- The choices are saved on your account.

Servers have an icon too; see [Servers](servers.md#a-servers-icon).

## The section a server opens on

**Settings → Language and appearance → Section a server opens on.** Pick, for example, **Console** and every server you open from the list or the dashboard lands on its console instead of the Overview. The choice is saved on your account and follows you between browsers.

- A link that names a section (such as one from a notification or the command palette) always opens that section.
- If the chosen section does not exist for a server (**Shell** on a game server, **Plugins** on Vanilla) or you do not have the permission for it, that server opens on **Overview** instead.
- **Overview** stays one click away. Choosing it again from the tab bar puts `?tab=Overview` in the address so a reload stays there.
- Leave it on **Overview** to go back to the default.

## Who can change what

| | Own language, theme, icons, first section | Panel defaults (language, theme) |
|---|---|---|
| Every administrator | Yes | No |
| Owner | Yes | Yes |

