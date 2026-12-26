import { defineNode, Param, Port } from '@remppeg/node-sdk';
import { countries, languages } from 'countries-list';

type Code = keyof typeof countries;
/** The two the flag library has no drawing for: parts of a British territory. */
const WITHOUT_FLAG = new Set<string>(['AC', 'TA']);

const names = (locale: string, type: 'region' | 'language') => new Intl.DisplayNames([locale], { type });

const OPTIONS = (Object.keys(countries) as Code[])
  .filter((code) => !WITHOUT_FLAG.has(code))
  .map((code) => ({
    value: code,
    label: names('ru', 'region').of(code) ?? countries[code].name,
    // Found by the English name, the local one and the code as well.
    search: `${countries[code].name} ${countries[code].native} ${code}`,
  }))
  .sort((a, b) => a.label.localeCompare(b.label, 'ru'));

/** The country in the chosen language and the languages spoken there, the main one first. */
export function describeCountry(code: Code, locale: 'ru' | 'en' | 'native') {
  const spoken = countries[code].languages;
  const languageName = (language: (typeof spoken)[number]) =>
    locale === 'native' ? languages[language].native
      : locale === 'en' ? languages[language].name
        // Lower case, as Russian writes them inside a sentence; some ICU builds capitalise.
        : (names('ru', 'language').of(language)?.toLocaleLowerCase('ru') ?? languages[language].name);
  return {
    name: locale === 'native' ? countries[code].native
      : locale === 'en' ? countries[code].name
        : (names('ru', 'region').of(code) ?? countries[code].name),
    code: String(code),
    language: spoken[0] ? languageName(spoken[0]) : '',
    languages: spoken.map(languageName).join(', '),
    languageCode: spoken[0] ?? '',
  };
}

export const CountryNode = defineNode({
  id: 'value.country',
  meta: {
    title: 'Country',
    category: 'value',
    icon: 'material-symbols:flag-outline-rounded',
    description: 'Страна из списка: название, флаг картинкой и язык, на котором там говорят',
  },
  inputs: {},
  outputs: {
    flag: Port.image({ label: 'Flag' }),
    name: Port.string({ label: 'Country' }),
    code: Port.string({ label: 'Country code' }),
    language: Port.string({ label: 'Main language' }),
    languages: Port.string({ label: 'All languages' }),
    languageCode: Port.string({ label: 'Language code' }),
  },
  params: {
    country: Param.select({ label: 'Country', default: 'RU', options: OPTIONS }),
    locale: Param.select({
      label: 'Names in',
      default: 'ru',
      options: [
        { value: 'ru', label: 'Русский' },
        { value: 'en', label: 'English' },
        { value: 'native', label: 'Местный' },
      ],
    }),
    shape: Param.select({
      label: 'Flag shape',
      default: '4x3',
      options: [
        { value: '4x3', label: '4:3' },
        { value: '1x1', label: 'Square' },
      ],
    }),
    width: Param.number({ label: 'Flag width', default: 1200, min: 32, max: 4096, integer: true, unit: 'px', slider: false }),
  },
  async processing({ params: { country, locale, shape, width }, ctx }) {
    // A drawing that ships with the library, so any size comes out sharp and nothing is fetched.
    const drawing = new URL(import.meta.resolve(`flag-icons/flags/${shape}/${country.toLowerCase()}.svg`));
    const height = shape === '1x1' ? width : Math.round((width * 3) / 4);
    const outPath = ctx.tempFile('.png');
    await ctx
      .ffmpeg()
      .input(decodeURIComponent(drawing.pathname), '-width', String(width), '-height', String(height))
      .outputOptions('-frames:v', '1')
      .output(outPath)
      .run();
    return { flag: outPath, ...describeCountry(country, locale) };
  },
});
