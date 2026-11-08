type Field = { type: string; pageNumber: number; placed: boolean; value: string | null };

/** Empty templates are requirements, never evidence of recipient review. */
export function completedInitialPages(fields: Field[], totalPages: number): number[] {
  return Array.from(new Set(fields.filter(f =>
    f.type === "initial" && f.placed && !!f.value?.trim() &&
    Number.isInteger(f.pageNumber) && f.pageNumber >= 1 && f.pageNumber <= totalPages,
  ).map(f => f.pageNumber))).sort((a, b) => a - b);
}

export function signingFlow(fields: Field[], totalPages: number) {
  return {
    reviewPageNumbers: Array.from({ length: Math.max(0, totalPages - 1) }, (_, i) => i + 1),
    finalPageNumber: totalPages,
    finalPageInitialsRequired: fields.some(f =>
      f.placed && f.type === "initial" && f.pageNumber === totalPages && !f.value?.trim()),
    signaturePageNumbers: Array.from(new Set(fields.filter(f => f.placed && f.type === "signature")
      .map(f => f.pageNumber))).sort((a, b) => a - b),
  };
}

export function signingConsentError(fields: Field[], totalPages: number, body: any): string | null {
  const completed = completedInitialPages(fields, totalPages);
  const flow = signingFlow(fields, totalPages);
  if (flow.reviewPageNumbers.some(p => !completed.includes(p))) {
    return "Please review and initial every preceding page before signing.";
  }
  // Old clients remain compatible only when actual final-page evidence exists.
  if (!completed.includes(totalPages) && body?.acknowledgeFinalPage !== true) {
    return "Please confirm that you have reviewed the final page before signing.";
  }
  if (flow.finalPageInitialsRequired && body?.combineFinalPageInitials !== true) {
    return "Please explicitly confirm the required final-page initials and signature together.";
  }
  return null;
}
