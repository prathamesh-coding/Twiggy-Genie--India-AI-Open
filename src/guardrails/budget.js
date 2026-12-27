export const DEFAULT_SECOND_CONFIRMATION_THRESHOLD_PAISE = 200000;

export function checkBudget(
  totalPaise,
  thresholdPaise = DEFAULT_SECOND_CONFIRMATION_THRESHOLD_PAISE
) {
  const total = Number(totalPaise);
  const threshold = Number(thresholdPaise);
  return {
    totalPaise: total,
    thresholdPaise: threshold,
    requiresSecondConfirmation: total > threshold,
  };
}
