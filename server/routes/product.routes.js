const express = require("express");
const router = express.Router();
const multer = require('multer');
const { v4: uuidv4 } = require('uuid');
const fs = require("fs");
const path = require("path");
const productController = require("../controllers/product.controller");
const verifyToken = require("../middleware/auth.middleware");
const authorizeRoles = require("../middleware/role.middleware");
const { validate } = require("../middleware/validate.middleware");
const { productSchema, applyDiscountSchema, filterProductsSchema } = require("../validation/validation");

const uploadsDirectory = path.resolve(__dirname, "..", "uploads");
fs.mkdirSync(uploadsDirectory, { recursive: true });

// CSV imports are temporary; product images are external URLs and are never uploaded.
const csvStorage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, uploadsDirectory);
  },
  filename: (req, file, cb) => cb(null, `csv-${uuidv4()}.csv`)
});
const csvUpload = multer({
  storage: csvStorage,
  limits: {
    fileSize: 5 * 1024 * 1024,
    files: 1
  }
});

/* ================= VIEW PRODUCTS ================= */
/* Customer + Staff + Admin */
router.get(
  "/",
  verifyToken,
  authorizeRoles("customer", "staff", "admin"),
  productController.getProducts
);

/* ================= SEARCH PRODUCTS ================= */
/* Customer + Staff + Admin */
router.get(
  "/search/query",
  verifyToken,
  authorizeRoles("customer", "staff", "admin"),
  productController.searchProducts
);

/* ================= FILTER PRODUCTS ================= */
/* Customer + Staff + Admin */
router.get(
  "/filter",
  verifyToken,
  authorizeRoles("customer", "staff", "admin"),
  validate(filterProductsSchema),
  productController.filterProducts
);

/* ================= LOW STOCK ================= */
/* Staff + Admin */
router.get(
  "/low-stock",
  verifyToken,
  authorizeRoles("staff", "admin"),
  productController.getLowStockProducts
);

/* ================= ADD PRODUCT ================= */
/* Staff + Admin */
router.post(
  "/",
  verifyToken,
  authorizeRoles("staff", "admin"),
  validate(productSchema),
  productController.addProduct
);

/* ================= UPDATE PRODUCT ================= */
/* Staff + Admin */
router.put(
  "/:id",
  verifyToken,
  authorizeRoles("staff", "admin"),
  validate(productSchema),
  productController.updateProduct
);

router.patch(
  "/:id/stock",
  verifyToken,
  authorizeRoles("staff", "admin"),
  productController.updateProductStock
);

/* ================= DELETE PRODUCT ================= */
/* Staff + Admin */
router.delete(
  "/:id",
  verifyToken,
  authorizeRoles("staff", "admin"),
  productController.deleteProduct
);

/* ================= GET PRODUCT IMAGE ================= */
/* Customer + Staff + Admin */
router.get(
  "/:id/image",
  verifyToken,
  authorizeRoles("customer", "staff", "admin"),
  productController.getProductImage
);

/* ================= DELETE PRODUCT IMAGE ================= */
/* Staff + Admin */
router.delete(
  "/:id/image",
  verifyToken,
  authorizeRoles("staff", "admin"),
  productController.deleteProductImage
);

/* ================= APPLY DISCOUNT ================= */
/* Admin Only */
router.put(
  "/apply-discount",
  verifyToken,
  authorizeRoles("admin"),
  validate(applyDiscountSchema),
  productController.applyDiscountToAll
);

/* ================= BULK UPLOAD CSV ================= */
/* Admin Only */
router.post(
  "/upload-csv",
  verifyToken,
  authorizeRoles("admin"),
  csvUpload.single('csvFile'),
  productController.uploadProductsCSV
);

/* ================= GET PRODUCT METADATA (Categories & Brands) ================= */
/* All authenticated roles can view */
router.get(
  "/metadata",
  verifyToken,
  authorizeRoles("customer", "staff", "admin"),
  productController.getProductMetadata
);

module.exports = router;