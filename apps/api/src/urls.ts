import { isMediaKind } from '@remppeg/node-sdk';
import { storage } from '@remppeg/infra';
import type { ArtifactDTO, AssetDTO, CharacterDTO, JobDTO, NodeStates, OutputsDTO } from '@remppeg/protocol';

/** Workers and Postgres only know S3 keys; links are signed at the edge, right before sending. */
export function signArtifact(artifact: ArtifactDTO): ArtifactDTO {
  if (artifact.kind === 'character') {
    return { ...artifact, photos: artifact.photos.map((photo) => ({ ...photo, artifact: signArtifact(photo.artifact as ArtifactDTO) as typeof photo.artifact })) };
  }
  if (!isMediaKind(artifact.kind) || !('s3Key' in artifact)) return artifact;
  return {
    ...artifact,
    url: storage.url(artifact.s3Key),
    ...(artifact.previewKey ? { previewUrl: storage.url(artifact.previewKey) } : {}),
    ...(artifact.thumbKey ? { thumbUrl: storage.url(artifact.thumbKey) } : {}),
  };
}

const signOutputs = (outputs: OutputsDTO | null): OutputsDTO | null =>
  outputs &&
  Object.fromEntries(Object.entries(outputs).map(([name, a]) => [name, signArtifact(a)]));

export const signJob = (job: JobDTO): JobDTO => ({ ...job, outputs: signOutputs(job.outputs) });

export const signAsset = (asset: AssetDTO): AssetDTO => ({
  ...asset,
  artifact: asset.artifact && signArtifact(asset.artifact),
});

export const signCharacter = (character: CharacterDTO): CharacterDTO => ({
  ...character,
  photos: character.photos.map((photo) => ({ ...photo, artifact: photo.artifact && signArtifact(photo.artifact) })),
});

export const signStates = (states: NodeStates): NodeStates =>
  Object.fromEntries(
    Object.entries(states).map(([id, state]) => [
      id,
      { ...state, outputs: signOutputs(state.outputs), job: state.job && signJob(state.job) },
    ]),
  );
