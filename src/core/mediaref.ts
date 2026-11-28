export const IMAGE_REF = /!\[([^\]\n]*)\]\(media:([0-9a-f]{12}\.(?:png|jpe?g|gif|webp))\)/g;

export const imageRef = (id: string, alt = "image") => `![${alt.replace(/[\]\n]/g, " ")}](media:${id})`;

export const imageRefs = (text: string): string[] => [...text.matchAll(IMAGE_REF)].map((m) => m[2]!);

export const withImagePaths = (text: string, path: (id: string) => string) =>
  text.replace(IMAGE_REF, (_all, alt: string, id: string) => `![${alt}](${path(id)})`);
