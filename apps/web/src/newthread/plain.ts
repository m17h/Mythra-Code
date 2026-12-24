/** A command's error without its code: the sentence after it says enough here. */
export const plain = (error: string): string => error.replace(/^[A-Z_]+ · /, "");
