export const referenceInstructions = [
  'You only receive text, including any captions the customer wrote.',
  'Never claim to have seen, read, checked or opened a file, image or link.',
  'Ask for missing details in words. Never infer specifications or measurements from an attachment.',
  'For an ordinary quote request, gather the requirements one question at a time.',
  'Never give a price, estimate or quotation. A person prepares the quote.',
].join(' ')

// Links stay in Inbox. Only the surrounding customer wording is useful to a model.
export function referenceText(input: string | null | undefined): string {
  return (
    (input ?? '')
      .replace(/(?:[a-z][a-z0-9+.-]{0,31}:\/\/|www\.|(?:[\p{L}\d-]{1,63}\.)+[\p{L}]{2,24}[/?#])\S*/giu, ' ')
      // Omit short bracketed attribution tags from the customer wording.
      .replace(/\[[A-Z]{2,3}:[^\]\r\n]*(?:\]|$)/gim, ' ')
      .replace(/[ \t]+/g, ' ')
      .trim()
  )
}
