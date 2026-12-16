/** The nine languages besides English. Each area file must give every one of them a text for every English key (checked at compile time). */
export type Lang = 'es' | 'fr' | 'de' | 'pt' | 'ru' | 'tr' | 'fa' | 'ar' | 'zh';
type PluralSuffix = 'zero' | 'one' | 'two' | 'few' | 'many' | 'other';
/** Every plain key of the English texts; plural forms are left to each language (Chinese has one form, Arabic six). */
type Complete<E> = { [K in keyof E as K extends `${string}_${PluralSuffix}` ? never : K]: string } & { [k: string]: string };

/**
 * One part of the panel's text (a page or a card) in all ten languages, kept together so a new or changed English text and its
 * translations are edited in one place. The English object is the source; see en.ts for the wording rules and placeholders.
 */
export function area<const E extends Record<string, string>>(en: E, others: Record<Lang, Complete<E>>): { en: E } & Record<Lang, Record<string, string>> {
  return { en, ...others };
}
