/**
 * What to ask an image model for, to make the reference photos of a character: one English prompt
 * for every view. The face comes first and from words; every other view is drawn from it, so that
 * all of them show one person.
 */
import { CHARACTER_VIEWS, type CharacterView } from '@remppeg/node-sdk';

/** Shapes that every model of "Персонаж2Сцена" and Nano Banana can draw. */
type PhotoRatio = '1:1' | '3:4' | '2:3';

const SHOTS: Record<CharacterView, { aspectRatio: PhotoRatio; shot: string }> = {
  face: {
    aspectRatio: '1:1',
    shot: 'Tight close-up portrait of the face and hair, looking straight into the camera, neutral relaxed expression, mouth closed, nothing covering the face.',
  },
  front: {
    aspectRatio: '3:4',
    shot: 'Waist-up portrait from the front, shoulders square to the camera, looking into the lens, arms relaxed at the sides.',
  },
  full: {
    aspectRatio: '2:3',
    shot: 'Full-length photo from head to toe, standing straight and facing the camera, arms relaxed, feet and shoes fully in frame with a margin around the body.',
  },
  quarter: {
    aspectRatio: '3:4',
    shot: 'Chest-up portrait with the head and shoulders turned about 45 degrees from the camera, both eyes visible.',
  },
  profile: {
    aspectRatio: '3:4',
    shot: 'Strict side profile, head and shoulders turned 90 degrees from the camera, looking straight ahead.',
  },
  back: {
    aspectRatio: '2:3',
    shot: 'Full-length view from directly behind, head to toe, showing the hair and the back of the clothes, the face not visible.',
  },
  other: {
    aspectRatio: '1:1',
    shot: 'Sharp close-up of the most distinctive detail of this character, such as a tattoo, a scar, a piece of jewellery or a favourite item.',
  },
};

export interface PhotoPrompt {
  view: CharacterView;
  aspectRatio: PhotoRatio;
  prompt: string;
}

/**
 * `appearance` goes in as it is: words in English work best. `hasPhotos` says that there is already
 * something to keep the likeness of, which only the face can do without.
 */
export function photoPrompts(
  appearance: string,
  { hasPhotos = false, views = Object.keys(CHARACTER_VIEWS) as CharacterView[] } = {},
): PhotoPrompt[] {
  const looks = appearance.trim();
  return views.map((view) => {
    const { aspectRatio, shot } = SHOTS[view];
    const prompt = [
      'Reference photo of one character, for keeping them recognisable in later pictures.',
      shot,
      ...(view !== 'face' || hasPhotos
        ? ['It is the very same person as in the reference photos: identical face, hair, skin, body type and outfit.']
        : []),
      ...(looks ? [`The character: ${looks}`] : []),
      'Plain light grey studio background, soft even light, sharp focus, natural colours, photorealistic unless the description asks for another style.',
      'One person, one view: no collage, no other people, no text, no watermark.',
    ].join(' ');
    return { view, aspectRatio, prompt };
  });
}
