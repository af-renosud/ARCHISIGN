import multer from "multer";

// Upload fields are flat strings (including JSON-encoded signer lists), not
// bracket-indexed arrays. Multer's array-index bound must be explicitly set:
// upgrading alone does not prevent sparse-array CPU exhaustion.
const limits = {
  fileSize: 50 * 1024 * 1024,
  fieldArrayIndexLimit: 0,
};

export const upload = multer({
  dest: "uploads/",
  limits,
  fileFilter: (_req, file, cb) => {
    if (file.mimetype === "application/pdf") {
      cb(null, true);
    } else {
      cb(new Error("Only PDF files are allowed"));
    }
  },
});
