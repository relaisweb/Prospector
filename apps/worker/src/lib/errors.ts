/** Erreurs API normalisées : {error:{code,message,requestId,details?}} sans pile ni secret. */
export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

export const badRequest = (code: string, message: string, details?: unknown) => new ApiError(422, code, message, details);
export const notFound = (what = "Ressource") => new ApiError(404, "NOT_FOUND", `${what} introuvable.`);
export const conflict = (code: string, message: string, details?: unknown) => new ApiError(409, code, message, details);
export const forbidden = (code: string, message: string, details?: unknown) => new ApiError(403, code, message, details);
