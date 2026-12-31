import type { CharacterDTO } from '@remppeg/protocol';
import { CHARACTER_VIEWS, type CharacterView } from '@remppeg/node-sdk';

const ORDER = Object.keys(CHARACTER_VIEWS) as CharacterView[];

/** How many photos are ready to be drawn from. */
export const photoCount = (character: CharacterDTO) => character.photos.filter((photo) => photo.status === 'ready').length;

/** The face of the card: the closest view there is. */
export const cover = (character: CharacterDTO) =>
  [...character.photos]
    .sort((a, b) => ORDER.indexOf(a.view) - ORDER.indexOf(b.view))
    .find((photo) => photo.artifact?.thumbUrl)?.artifact?.thumbUrl;
