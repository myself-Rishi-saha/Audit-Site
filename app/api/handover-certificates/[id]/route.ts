
// import { NextResponse } from "next/server";
// import { cookies } from "next/headers";
// import { jwtVerify } from "jose";
// import type { RowDataPacket, ResultSetHeader } from "mysql2/promise";
// import { getDatabase } from "@/lib/db";
// import type { PoolConnection } from "mysql2/promise";
// import { attachEvidenceFiles } from "@/lib/report-files";

// const EMPLOYEE_COOKIE = "auditdesk_session";
// const ADMIN_COOKIE = "auditdesk_admin_session";

// type RouteContext = {
//   params: Promise<{ id: string }>;
// };

// type HandoverCertificateRow = RowDataPacket & {
//   id: string;
//   employee_id: string;
//   employee_name: string;
//   customer_id: string | null;
//   customer_name: string | null;
//   customer_address: string | null;
//   customer_gst_no: string | null;
//   customer_contact_number: string | null;
//   template_id: string | null;
//   template_snapshot: unknown;
//   form_data: unknown;
//   evidence: unknown;
//   signatures: unknown;
//   status: string;
//   created_at: string | Date;
//   updated_at: string | Date;
//   submitted_at: string | Date | null;
// };

// function getAuthSecret() {
//   const secret = process.env.AUTH_SECRET;

//   if (!secret) {
//     throw new Error("AUTH_SECRET is not configured");
//   }

//   return new TextEncoder().encode(secret);
// }

// function parseJson(value: unknown, fallback: unknown = {}) {
//   if (typeof value === "string") {
//     try {
//       return JSON.parse(value);
//     } catch {
//       return fallback;
//     }
//   }

//   return value ?? fallback;
// }

// function parseObject(value: unknown): Record<string, unknown> {
//   const parsed = parseJson(value, {});

//   return parsed !== null &&
//     typeof parsed === "object" &&
//     !Array.isArray(parsed)
//     ? (parsed as Record<string, unknown>)
//     : {};
// }

// function isEnabled(value: unknown): boolean {
//   return value === true || value === 1 || value === "1";
// }

// function toIsoString(value: string | Date | null | undefined) {
//   if (value == null) return null;

//   if (value instanceof Date) {
//     return value.toISOString();
//   }

//   const date = new Date(
//     /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(value)
//       ? `${value.replace(" ", "T")}Z`
//       : value,
//   );

//   return Number.isNaN(date.getTime()) ? String(value) : date.toISOString();
// }

// function mapHandoverCertificate(row: HandoverCertificateRow) {
//   const snapshot = parseObject(row.template_snapshot);

//   const template =
//     Object.keys(snapshot).length > 0
//       ? snapshot
//       : {
//           id: row.template_id || "handover-certificate",
//           type: "HANDOVER_CERTIFICATE",
//           title: "Handover Certificate",
//           sections: [],
//         };

//   return {
//     id: String(row.id),
//     employeeId: String(row.employee_id),
//     employeeName: String(row.employee_name),

//     customerId:
//       row.customer_id == null ? null : String(row.customer_id),
//     customerName: row.customer_name,
//     customerAddress: row.customer_address,

//     customerGstNo:
//       row.customer_gst_no == null
//         ? null
//         : String(row.customer_gst_no),

//     customerContactNumber:
//       row.customer_contact_number == null
//         ? null
//         : String(row.customer_contact_number),

//     templateId: String(row.template_id || "handover-certificate"),
//     templateSnapshot: template,
//     template,
//     formData: parseObject(row.form_data),
//     evidence: parseObject(row.evidence),
//     signatures: parseObject(row.signatures),
//     status: String(row.status || "").toUpperCase(),
//     createdAt: toIsoString(row.created_at),
//     updatedAt: toIsoString(row.updated_at),
//     submittedAt: toIsoString(row.submitted_at),
//   };
// }

// // ----------------------------------------------------
// // ACCESS CONTEXT
// // ----------------------------------------------------

// async function getAccessContext() {
//   const cookieStore = await cookies();

//   const adminToken = cookieStore.get(ADMIN_COOKIE)?.value;
//   const employeeToken = cookieStore.get(EMPLOYEE_COOKIE)?.value;

//   if (adminToken) {
//     try {
//       const { payload } = await jwtVerify(
//         adminToken,
//         getAuthSecret(),
//       );

//       if (!payload.id || payload.role !== "admin") {
//         return {
//           error: NextResponse.json(
//             { error: "Unauthorized." },
//             { status: 401 },
//           ),
//         };
//       }

//       return { role: "admin" as const };
//     } catch {
//       return {
//         error: NextResponse.json(
//           { error: "Invalid or expired admin session." },
//           { status: 401 },
//         ),
//       };
//     }
//   }

//   if (!employeeToken) {
//     return {
//       error: NextResponse.json(
//         { error: "Authentication required." },
//         { status: 401 },
//       ),
//     };
//   }

//   let payload;

//   try {
//     const result = await jwtVerify(
//       employeeToken,
//       getAuthSecret(),
//     );

//     payload = result.payload;
//   } catch {
//     return {
//       error: NextResponse.json(
//         { error: "Invalid or expired employee session." },
//         { status: 401 },
//       ),
//     };
//   }

//   if (!payload.id || payload.role !== "auditor") {
//     return {
//       error: NextResponse.json(
//         { error: "Unauthorized." },
//         { status: 401 },
//       ),
//     };
//   }

//   const db = getDatabase();

//   const [employees] = await db.execute<RowDataPacket[]>(
//     `SELECT
//        id,
//        role,
//        is_active,
//        can_access_handover_certificate
//      FROM employees
//      WHERE id = ?
//      LIMIT 1`,
//     [String(payload.id)],
//   );

//   const employee = employees[0];

//   if (
//     !employee ||
//     !isEnabled(employee.is_active) ||
//     employee.role !== "auditor"
//   ) {
//     return {
//       error: NextResponse.json(
//         {
//           error:
//             "Your employee account is inactive or unauthorized.",
//         },
//         { status: 403 },
//       ),
//     };
//   }

//   if (!isEnabled(employee.can_access_handover_certificate)) {
//     return {
//       error: NextResponse.json(
//         {
//           error:
//             "You do not have permission to access handover certificates.",
//         },
//         { status: 403 },
//       ),
//     };
//   }

//   return {
//     role: "auditor" as const,
//     employeeId: String(employee.id),
//   };
// }

// // ----------------------------------------------------
// // DATABASE SELECT
// // ----------------------------------------------------

// const CERTIFICATE_SELECT = `
//   SELECT
//     id,
//     employee_id,
//     employee_name,
//     customer_id,
//     customer_name,
//     customer_address,
//     customer_gst_no,
//     customer_contact_number,
//     template_id,
//     template_snapshot,
//     form_data,
//     evidence,
//     signatures,
//     status,
//     created_at,
//     updated_at,
//     submitted_at
//   FROM handover_certificates
// `;

// // ----------------------------------------------------
// // GET /api/handover-certificates/[id]
// // ----------------------------------------------------

// export async function GET(
//   _request: Request,
//   { params }: RouteContext,
// ) {
//   try {
//     const { id } = await params;
//     const access = await getAccessContext();

//     if (access.error) return access.error;

//     const db = getDatabase();

//     const [rows] = await db.execute<HandoverCertificateRow[]>(
//       `${CERTIFICATE_SELECT} WHERE id = ? LIMIT 1`,
//       [id],
//     );

//     const certificate = rows[0];

//     if (!certificate) {
//       return NextResponse.json(
//         { error: "Handover Certificate not found." },
//         { status: 404 },
//       );
//     }

//     if (
//       access.role === "auditor" &&
//       certificate.employee_id !== access.employeeId
//     ) {
//       return NextResponse.json(
//         {
//           error:
//             "You cannot access another employee's handover certificate.",
//         },
//         { status: 403 },
//       );
//     }

//     return NextResponse.json(
//       mapHandoverCertificate(certificate),
//     );
//   } catch (error) {
//     console.error("Get handover certificate error:", error);

//     return NextResponse.json(
//       { error: "Failed to get handover certificate." },
//       { status: 500 },
//     );
//   }
// }

// // ----------------------------------------------------
// // PUT /api/handover-certificates/[id]
// //
// // Admin: may edit report data while preserving ownership,
// // customer details, template, and status.
// //
// // Employee: may edit only their own DRAFT certificates.
// // ----------------------------------------------------

// // export async function PUT(
// //   request: Request,
// //   { params }: RouteContext,
// // ) {
// //   try {
// //     const { id } = await params;
// //     const access = await getAccessContext();

// //     if (access.error) return access.error;

// //     const db = getDatabase();

// //     const [rows] = await db.execute<HandoverCertificateRow[]>(
// //       `${CERTIFICATE_SELECT} WHERE id = ? LIMIT 1`,
// //       [id],
// //     );

// //     const existing = rows[0];

// //     if (!existing) {
// //       return NextResponse.json(
// //         { error: "Handover Certificate not found." },
// //         { status: 404 },
// //       );
// //     }

// //     if (
// //       access.role === "auditor" &&
// //       existing.employee_id !== access.employeeId
// //     ) {
// //       return NextResponse.json(
// //         {
// //           error:
// //             "You cannot edit another employee's handover certificate.",
// //         },
// //         { status: 403 },
// //       );
// //     }

// //     if (
// //       access.role === "auditor" &&
// //       String(existing.status).toUpperCase() !== "DRAFT"
// //     ) {
// //       return NextResponse.json(
// //         {
// //           error:
// //             "Only draft handover certificates can be edited by employees.",
// //         },
// //         { status: 403 },
// //       );
// //     }

// //     let body: Record<string, unknown>;

// //     try {
// //       const parsed: unknown = await request.json();

// //       if (
// //         !parsed ||
// //         typeof parsed !== "object" ||
// //         Array.isArray(parsed)
// //       ) {
// //         return NextResponse.json(
// //           { error: "Request body must be a JSON object." },
// //           { status: 400 },
// //         );
// //       }

// //       body = parsed as Record<string, unknown>;
// //     } catch {
// //       return NextResponse.json(
// //         { error: "Invalid JSON request body." },
// //         { status: 400 },
// //       );
// //     }

// //     // Preserve stored data if a property is omitted.
// //     const formData =
// //       body.formData === undefined
// //         ? parseObject(existing.form_data)
// //         : parseObject(body.formData);

// //     const evidence =
// //       body.evidence === undefined
// //         ? parseObject(existing.evidence)
// //         : parseObject(body.evidence);

// //     const signatures =
// //       body.signatures === undefined
// //         ? parseObject(existing.signatures)
// //         : parseObject(body.signatures);

// //     const isAdmin = access.role === "admin";

// //     const [result] = await db.execute<ResultSetHeader>(
// //       `UPDATE handover_certificates
// //        SET
// //          form_data = ?,
// //          evidence = ?,
// //          signatures = ?,
// //          updated_at = UTC_TIMESTAMP(3)
// //        WHERE id = ?
// //          AND (
// //            ? = 1
// //            OR (
// //              employee_id = ?
// //              AND UPPER(status) = 'DRAFT'
// //            )
// //          )`,
// //       [
// //         JSON.stringify(formData),
// //         JSON.stringify(evidence),
// //         JSON.stringify(signatures),
// //         id,
// //         isAdmin ? 1 : 0,
// //         access.role === "auditor" ? access.employeeId : "",
// //       ],
// //     );

// //     if (result.affectedRows === 0) {
// //       return NextResponse.json(
// //         {
// //           error:
// //             "Handover Certificate could not be updated. It may have changed or is no longer editable.",
// //         },
// //         { status: 409 },
// //       );
// //     }

// //     const [updatedRows] =
// //       await db.execute<HandoverCertificateRow[]>(
// //         `${CERTIFICATE_SELECT} WHERE id = ? LIMIT 1`,
// //         [id],
// //       );

// //     if (!updatedRows[0]) {
// //       return NextResponse.json(
// //         {
// //           error:
// //             "Updated handover certificate could not be retrieved.",
// //         },
// //         { status: 500 },
// //       );
// //     }

// //     return NextResponse.json(
// //       mapHandoverCertificate(updatedRows[0]),
// //     );
// //   } catch (error) {
// //     console.error("Update handover certificate error:", error);

// //     return NextResponse.json(
// //       { error: "Failed to update handover certificate." },
// //       { status: 500 },
// //     );
// //   }
// // }
// // ----------------------------------------------------
// // PUT /api/handover-certificates/[id]
// //
// // Admin: may edit report data while preserving ownership,
// // customer details, template, and status.
// //
// // Employee: may edit only their own DRAFT certificates.
// // ----------------------------------------------------

// export async function PUT(
//   request: Request,
//   { params }: RouteContext,
// ) {
//   let connection: PoolConnection | null = null;
//   let transactionStarted = false;

//   try {
//     const { id } = await params;
//     const access = await getAccessContext();

//     if (access.error) return access.error;

//     // -----------------------------------------------
//     // REQUEST BODY
//     // -----------------------------------------------

//     let body: Record<string, unknown>;

//     try {
//       const parsed: unknown = await request.json();

//       if (
//         !parsed ||
//         typeof parsed !== "object" ||
//         Array.isArray(parsed)
//       ) {
//         return NextResponse.json(
//           { error: "Request body must be a JSON object." },
//           { status: 400 },
//         );
//       }

//       body = parsed as Record<string, unknown>;
//     } catch {
//       return NextResponse.json(
//         { error: "Invalid JSON request body." },
//         { status: 400 },
//       );
//     }

//     // -----------------------------------------------
//     // DATABASE TRANSACTION
//     // -----------------------------------------------

//     const db = getDatabase();
//     connection = await db.getConnection();

//     await connection.beginTransaction();
//     transactionStarted = true;

//     // Lock the certificate while updating it.
//     const [rows] =
//       await connection.execute<HandoverCertificateRow[]>(
//         `${CERTIFICATE_SELECT}
//          WHERE id = ?
//          LIMIT 1
//          FOR UPDATE`,
//         [id],
//       );

//     const existing = rows[0];

//     if (!existing) {
//       return NextResponse.json(
//         { error: "Handover Certificate not found." },
//         { status: 404 },
//       );
//     }

//     // -----------------------------------------------
//     // ACCESS VALIDATION
//     // -----------------------------------------------

//     if (
//       access.role === "auditor" &&
//       existing.employee_id !== access.employeeId
//     ) {
//       return NextResponse.json(
//         {
//           error:
//             "You cannot edit another employee's handover certificate.",
//         },
//         { status: 403 },
//       );
//     }

//     const existingStatus = String(
//       existing.status,
//     ).toUpperCase();

//     if (
//       access.role === "auditor" &&
//       existingStatus !== "DRAFT"
//     ) {
//       return NextResponse.json(
//         {
//           error:
//             "Only draft handover certificates can be edited by employees.",
//         },
//         { status: 403 },
//       );
//     }

//     // -----------------------------------------------
//     // PRESERVE OMITTED DATA
//     // -----------------------------------------------

//     const formData =
//       body.formData === undefined
//         ? parseObject(existing.form_data)
//         : parseObject(body.formData);

//     const evidence =
//       body.evidence === undefined
//         ? parseObject(existing.evidence)
//         : parseObject(body.evidence);

//     const signatures =
//       body.signatures === undefined
//         ? parseObject(existing.signatures)
//         : parseObject(body.signatures);

//     // -----------------------------------------------
//     // ATTACH LOCAL EVIDENCE FILES
//     // -----------------------------------------------

//     await attachEvidenceFiles(connection, {
//       evidence,
//       reportType: "handover",
//       reportId: id,
//       uploaderRole: access.role,
//       uploaderId:
//         access.role === "admin"
//           ? "ADMIN"
//           : access.employeeId,
//       allowNewFiles: existingStatus === "DRAFT",
//     });

//     // -----------------------------------------------
//     // UPDATE CERTIFICATE
//     // -----------------------------------------------

//     const [result] =
//       await connection.execute<ResultSetHeader>(
//         `UPDATE handover_certificates
//          SET
//            form_data = ?,
//            evidence = ?,
//            signatures = ?,
//            updated_at = UTC_TIMESTAMP(3)
//          WHERE id = ?`,
//         [
//           JSON.stringify(formData),
//           JSON.stringify(evidence),
//           JSON.stringify(signatures),
//           id,
//         ],
//       );

//     if (result.affectedRows === 0) {
//       return NextResponse.json(
//         {
//           error:
//             "Handover Certificate could not be updated.",
//         },
//         { status: 409 },
//       );
//     }

//     // -----------------------------------------------
//     // READ UPDATED CERTIFICATE
//     // -----------------------------------------------

//     const [updatedRows] =
//       await connection.execute<HandoverCertificateRow[]>(
//         `${CERTIFICATE_SELECT}
//          WHERE id = ?
//          LIMIT 1`,
//         [id],
//       );

//     if (!updatedRows[0]) {
//       throw new Error(
//         "Updated handover certificate could not be retrieved.",
//       );
//     }

//     // -----------------------------------------------
//     // COMMIT
//     // -----------------------------------------------

//     await connection.commit();
//     transactionStarted = false;

//     return NextResponse.json(
//       mapHandoverCertificate(updatedRows[0]),
//     );
//   } catch (error) {
//     console.error(
//       "Update handover certificate error:",
//       error,
//     );

//     return NextResponse.json(
//       { error: "Failed to update handover certificate." },
//       { status: 500 },
//     );
//   } finally {
//     if (connection) {
//       if (transactionStarted) {
//         await connection.rollback();
//       }

//       connection.release();
//     }
//   }
// }

// // ----------------------------------------------------
// // DELETE /api/handover-certificates/[id]
// //
// // Only DRAFT certificates can be deleted.
// // Employees may delete only their own drafts.
// // ----------------------------------------------------

// export async function DELETE(
//   _request: Request,
//   { params }: RouteContext,
// ) {
//   try {
//     const { id } = await params;
//     const access = await getAccessContext();

//     if (access.error) return access.error;

//     const db = getDatabase();

//     const [rows] = await db.execute<RowDataPacket[]>(
//       `SELECT id, employee_id, status
//        FROM handover_certificates
//        WHERE id = ?
//        LIMIT 1`,
//       [id],
//     );

//     const certificate = rows[0];

//     if (!certificate) {
//       return NextResponse.json(
//         { error: "Handover Certificate not found." },
//         { status: 404 },
//       );
//     }

//     if (
//       access.role === "auditor" &&
//       String(certificate.employee_id) !== access.employeeId
//     ) {
//       return NextResponse.json(
//         {
//           error:
//             "You cannot delete another employee's handover certificate.",
//         },
//         { status: 403 },
//       );
//     }

//     if (
//       String(certificate.status).toUpperCase() !== "DRAFT"
//     ) {
//       return NextResponse.json(
//         {
//           error:
//             "Only draft handover certificates can be deleted.",
//         },
//         { status: 403 },
//       );
//     }

//     const [result] = await db.execute<ResultSetHeader>(
//       `DELETE FROM handover_certificates
//        WHERE id = ?
//          AND UPPER(status) = 'DRAFT'
//          AND (
//            ? = 1
//            OR employee_id = ?
//          )`,
//       [
//         id,
//         access.role === "admin" ? 1 : 0,
//         access.role === "auditor" ? access.employeeId : "",
//       ],
//     );

//     if (result.affectedRows === 0) {
//       return NextResponse.json(
//         {
//           error:
//             "Draft handover certificate could not be deleted.",
//         },
//         { status: 409 },
//       );
//     }

//     return NextResponse.json({
//       success: true,
//       message:
//         "Draft handover certificate deleted successfully.",
//     });
//   } catch (error) {
//     console.error("Delete handover certificate error:", error);

//     return NextResponse.json(
//       { error: "Failed to delete handover certificate." },
//       { status: 500 },
//     );
//   }
// }

import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { jwtVerify } from "jose";
import type {
  RowDataPacket,
  ResultSetHeader,
  PoolConnection,
} from "mysql2/promise";
import { unlink } from "node:fs/promises";
import path from "node:path";
import { getDatabase } from "@/lib/db";
import { attachEvidenceFiles,collectLocalEvidenceFileIds } from "@/lib/report-files";

const EMPLOYEE_COOKIE = "auditdesk_session";
const ADMIN_COOKIE = "auditdesk_admin_session";

type RouteContext = {
  params: Promise<{ id: string }>;
};
interface AttachedFileRow extends RowDataPacket {
  id: string;
  storage_name: string;
}
type AccessContext =
  | { role: "admin" }
  | { role: "auditor"; employeeId: string }
  | { error: Response };

type HandoverCertificateRow = RowDataPacket & {
  id: string;
  employee_id: string;
  employee_name: string;
  customer_id: string | null;
  customer_name: string | null;
  customer_address: string | null;
  customer_gst_no: string | null;
  customer_contact_number: string | null;
  template_id: string | null;
  template_snapshot: unknown;
  form_data: unknown;
  evidence: unknown;
  signatures: unknown;
  status: string;
  created_at: string | Date;
  updated_at: string | Date;
  submitted_at: string | Date | null;
};
type RemovedEvidenceFileRow = RowDataPacket & {
  id: string;
  storage_name: string;
};

// ----------------------------------------------------
// AUTHENTICATION
// ----------------------------------------------------

function getAuthSecret() {
  const secret = process.env.AUTH_SECRET;

  if (!secret) {
    throw new Error("AUTH_SECRET is not configured");
  }

  return new TextEncoder().encode(secret);
}

function isEnabled(value: unknown): boolean {
  return value === true || value === 1 || value === "1";
}

// ----------------------------------------------------
// JSON HELPERS
// ----------------------------------------------------

function parseJson(value: unknown, fallback: unknown = {}) {
  if (typeof value === "string") {
    try {
      return JSON.parse(value);
    } catch {
      return fallback;
    }
  }

  return value ?? fallback;
}

function parseObject(value: unknown): Record<string, unknown> {
  const parsed = parseJson(value, {});

  return (
    parsed !== null &&
    typeof parsed === "object" &&
    !Array.isArray(parsed)
  )
    ? (parsed as Record<string, unknown>)
    : {};
}

// ----------------------------------------------------
// DATE HELPER
// ----------------------------------------------------

function toIsoString(value: string | Date | null | undefined) {
  if (value == null) return null;

  if (value instanceof Date) {
    return value.toISOString();
  }

  const date = new Date(
    /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(value)
      ? `${value.replace(" ", "T")}Z`
      : value,
  );

  return Number.isNaN(date.getTime())
    ? String(value)
    : date.toISOString();
}

// ----------------------------------------------------
// RESPONSE MAPPER
// ----------------------------------------------------

function mapHandoverCertificate(
  row: HandoverCertificateRow,
) {
  const snapshot = parseObject(row.template_snapshot);

  const template =
    Object.keys(snapshot).length > 0
      ? snapshot
      : {
          id: row.template_id || "handover-certificate",
          type: "HANDOVER_CERTIFICATE",
          title: "Handover Certificate",
          sections: [],
        };

  return {
    id: String(row.id),

    employeeId: String(row.employee_id),
    employeeName: String(row.employee_name),

    customerId:
      row.customer_id == null
        ? null
        : String(row.customer_id),

    customerName: row.customer_name,
    customerAddress: row.customer_address,

    customerGstNo:
      row.customer_gst_no == null
        ? null
        : String(row.customer_gst_no),

    customerContactNumber:
      row.customer_contact_number == null
        ? null
        : String(row.customer_contact_number),

    templateId: String(
      row.template_id || "handover-certificate",
    ),

    templateSnapshot: template,
    template,

    formData: parseObject(row.form_data),
    evidence: parseObject(row.evidence),
    signatures: parseObject(row.signatures),

    status: String(row.status || "").toUpperCase(),

    createdAt: toIsoString(row.created_at),
    updatedAt: toIsoString(row.updated_at),
    submittedAt: toIsoString(row.submitted_at),
  };
}

// ----------------------------------------------------
// ACCESS CONTEXT
//
// Admin: all certificates.
// Employee: only own certificates, with permission.
// ----------------------------------------------------

async function getAccessContext(): Promise<AccessContext> {
  const cookieStore = await cookies();

  const adminToken = cookieStore.get(ADMIN_COOKIE)?.value;
  const employeeToken = cookieStore.get(EMPLOYEE_COOKIE)?.value;

  // -----------------------------------------------
  // ADMIN AUTHENTICATION
  // -----------------------------------------------

  if (adminToken) {
    try {
      const { payload } = await jwtVerify(
        adminToken,
        getAuthSecret(),
      );

      if (
        payload.id !== "ADMIN" ||
        payload.role !== "admin"
      ) {
        return {
          error: NextResponse.json(
            { error: "Unauthorized." },
            { status: 401 },
          ),
        };
      }

      return { role: "admin" };
    } catch {
      return {
        error: NextResponse.json(
          { error: "Invalid or expired admin session." },
          { status: 401 },
        ),
      };
    }
  }

  // -----------------------------------------------
  // EMPLOYEE AUTHENTICATION
  // -----------------------------------------------

  if (!employeeToken) {
    return {
      error: NextResponse.json(
        { error: "Authentication required." },
        { status: 401 },
      ),
    };
  }

  let payload;

  try {
    const result = await jwtVerify(
      employeeToken,
      getAuthSecret(),
    );

    payload = result.payload;
  } catch {
    return {
      error: NextResponse.json(
        { error: "Invalid or expired employee session." },
        { status: 401 },
      ),
    };
  }

  if (!payload.id || payload.role !== "auditor") {
    return {
      error: NextResponse.json(
        { error: "Unauthorized." },
        { status: 401 },
      ),
    };
  }

  // -----------------------------------------------
  // RECHECK EMPLOYEE IN DATABASE
  // -----------------------------------------------

  const db = getDatabase();

  const [employees] = await db.execute<RowDataPacket[]>(
    `SELECT
       id,
       role,
       is_active,
       can_access_handover_certificate
     FROM employees
     WHERE id = ?
     LIMIT 1`,
    [String(payload.id)],
  );

  const employee = employees[0];

  if (
    !employee ||
    !isEnabled(employee.is_active) ||
    employee.role !== "auditor"
  ) {
    return {
      error: NextResponse.json(
        {
          error:
            "Your employee account is inactive or unauthorized.",
        },
        { status: 403 },
      ),
    };
  }

  if (!isEnabled(employee.can_access_handover_certificate)) {
    return {
      error: NextResponse.json(
        {
          error:
            "You do not have permission to access handover certificates.",
        },
        { status: 403 },
      ),
    };
  }

  return {
    role: "auditor",
    employeeId: String(employee.id),
  };
}

// ----------------------------------------------------
// DATABASE SELECT
// ----------------------------------------------------

const CERTIFICATE_SELECT = `
  SELECT
    id,
    employee_id,
    employee_name,
    customer_id,
    customer_name,
    customer_address,
    customer_gst_no,
    customer_contact_number,
    template_id,
    template_snapshot,
    form_data,
    evidence,
    signatures,
    status,
    created_at,
    updated_at,
    submitted_at
  FROM handover_certificates
`;

// ----------------------------------------------------
// GET /api/handover-certificates/[id]
//
// Admin: view any certificate.
// Employee: view only own certificate.
// ----------------------------------------------------

export async function GET(
  _request: Request,
  { params }: RouteContext,
) {
  try {
    const { id } = await params;

    const access = await getAccessContext();

    if ("error" in access) {
      return access.error;
    }

    const db = getDatabase();

    const [rows] =
      await db.execute<HandoverCertificateRow[]>(
        `${CERTIFICATE_SELECT}
         WHERE id = ?
         LIMIT 1`,
        [id],
      );

    const certificate = rows[0];

    if (!certificate) {
      return NextResponse.json(
        { error: "Handover Certificate not found." },
        { status: 404 },
      );
    }

    if (
      access.role === "auditor" &&
      String(certificate.employee_id) !== access.employeeId
    ) {
      return NextResponse.json(
        {
          error:
            "You cannot access another employee's handover certificate.",
        },
        { status: 403 },
      );
    }

    return NextResponse.json(
      mapHandoverCertificate(certificate),
    );
  } catch (error) {
    console.error(
      "Get handover certificate error:",
      error,
    );

    return NextResponse.json(
      { error: "Failed to get handover certificate." },
      { status: 500 },
    );
  }
}

// ----------------------------------------------------
// PUT /api/handover-certificates/[id]
//
// Admin:
// - May edit DRAFT and COMPLETED certificates.
// - May attach new evidence only to DRAFT certificates.
//
// Employee:
// - May edit only own DRAFT certificates.
// - May attach new evidence only to own DRAFT certificates.
//
// Existing customer details, template, ownership and
// status are preserved.
// ----------------------------------------------------

// export async function PUT(
//   request: Request,
//   { params }: RouteContext,
// ) {
//   let connection: PoolConnection | null = null;
//   let transactionStarted = false;

//   try {
//     const { id } = await params;

//     const access = await getAccessContext();

//     if ("error" in access) {
//       return access.error;
//     }

//     // -----------------------------------------------
//     // REQUEST BODY
//     // -----------------------------------------------

//     let body: Record<string, unknown>;

//     try {
//       const parsed: unknown = await request.json();

//       if (
//         !parsed ||
//         typeof parsed !== "object" ||
//         Array.isArray(parsed)
//       ) {
//         return NextResponse.json(
//           { error: "Request body must be a JSON object." },
//           { status: 400 },
//         );
//       }

//       body = parsed as Record<string, unknown>;
//     } catch {
//       return NextResponse.json(
//         { error: "Invalid JSON request body." },
//         { status: 400 },
//       );
//     }

//     // -----------------------------------------------
//     // DATABASE TRANSACTION
//     // -----------------------------------------------

//     const db = getDatabase();

//     connection = await db.getConnection();

//     await connection.beginTransaction();
//     transactionStarted = true;

//     // Lock the certificate to prevent concurrent updates.
//     const [rows] =
//       await connection.execute<HandoverCertificateRow[]>(
//         `${CERTIFICATE_SELECT}
//          WHERE id = ?
//          LIMIT 1
//          FOR UPDATE`,
//         [id],
//       );

//     const existing = rows[0];

//     if (!existing) {
//       await connection.rollback();
//       transactionStarted = false;

//       return NextResponse.json(
//         { error: "Handover Certificate not found." },
//         { status: 404 },
//       );
//     }

//     // -----------------------------------------------
//     // ACCESS VALIDATION
//     // -----------------------------------------------

//     if (
//       access.role === "auditor" &&
//       String(existing.employee_id) !== access.employeeId
//     ) {
//       await connection.rollback();
//       transactionStarted = false;

//       return NextResponse.json(
//         {
//           error:
//             "You cannot edit another employee's handover certificate.",
//         },
//         { status: 403 },
//       );
//     }

//     const existingStatus = String(
//       existing.status,
//     ).toUpperCase();

//     if (
//       access.role === "auditor" &&
//       existingStatus !== "DRAFT"
//     ) {
//       await connection.rollback();
//       transactionStarted = false;

//       return NextResponse.json(
//         {
//           error:
//             "Only draft handover certificates can be edited by employees.",
//         },
//         { status: 403 },
//       );
//     }

//     // -----------------------------------------------
//     // PRESERVE OMITTED DATA
//     // -----------------------------------------------

//     const formData =
//       body.formData === undefined
//         ? parseObject(existing.form_data)
//         : parseObject(body.formData);

//     const evidence =
//       body.evidence === undefined
//         ? parseObject(existing.evidence)
//         : parseObject(body.evidence);

//     const signatures =
//       body.signatures === undefined
//         ? parseObject(existing.signatures)
//         : parseObject(body.signatures);

//     // -----------------------------------------------
//     // ATTACH LOCAL EVIDENCE FILES
//     // -----------------------------------------------

//     await attachEvidenceFiles(connection, {
//       evidence,
//       reportType: "handover",
//       reportId: id,
//       uploaderRole: access.role,
//       uploaderId:
//         access.role === "admin"
//           ? "ADMIN"
//           : access.employeeId,
//       allowNewFiles: existingStatus === "DRAFT",
//     });

//     // -----------------------------------------------
//     // UPDATE CERTIFICATE
//     // -----------------------------------------------

//     await connection.execute<ResultSetHeader>(
//       `UPDATE handover_certificates
//        SET
//          form_data = ?,
//          evidence = ?,
//          signatures = ?,
//          updated_at = UTC_TIMESTAMP(3)
//        WHERE id = ?`,
//       [
//         JSON.stringify(formData),
//         JSON.stringify(evidence),
//         JSON.stringify(signatures),
//         id,
//       ],
//     );

//     // -----------------------------------------------
//     // READ UPDATED CERTIFICATE
//     // -----------------------------------------------

//     const [updatedRows] =
//       await connection.execute<HandoverCertificateRow[]>(
//         `${CERTIFICATE_SELECT}
//          WHERE id = ?
//          LIMIT 1`,
//         [id],
//       );

//     if (!updatedRows[0]) {
//       throw new Error(
//         "Updated handover certificate could not be retrieved.",
//       );
//     }

//     // -----------------------------------------------
//     // COMMIT
//     // -----------------------------------------------

//     await connection.commit();
//     transactionStarted = false;

//     return NextResponse.json(
//       mapHandoverCertificate(updatedRows[0]),
//     );
//   } catch (error) {
//     console.error(
//       "Update handover certificate error:",
//       error,
//     );

//     return NextResponse.json(
//       { error: "Failed to update handover certificate." },
//       { status: 500 },
//     );
//   } finally {
//     if (connection) {
//       try {
//         if (transactionStarted) {
//           await connection.rollback();
//         }
//       } catch (rollbackError) {
//         console.error(
//           "Handover Certificate rollback error:",
//           rollbackError,
//         );
//       } finally {
//         connection.release();
//       }
//     }
//   }
// }

export async function PUT(
  request: Request,
  { params }: RouteContext,
) {
  let connection: PoolConnection | undefined;
  let transactionStarted = false;

  let removedEvidenceFiles: RemovedEvidenceFileRow[] = [];

  try {
    const { id } = await params;

    const access = await getAccessContext();

    if ("error" in access) {
      return access.error;
    }

    // -----------------------------------------------
    // REQUEST BODY
    // -----------------------------------------------

    let body: Record<string, unknown>;

    try {
      const parsed: unknown = await request.json();

      if (
        !parsed ||
        typeof parsed !== "object" ||
        Array.isArray(parsed)
      ) {
        return NextResponse.json(
          { error: "Request body must be a JSON object." },
          { status: 400 },
        );
      }

      body = parsed as Record<string, unknown>;
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON request body." },
        { status: 400 },
      );
    }

    // -----------------------------------------------
    // DATABASE TRANSACTION
    // -----------------------------------------------

    const db = getDatabase();

    connection = await db.getConnection();

    await connection.beginTransaction();
    transactionStarted = true;

    // Lock certificate to prevent concurrent updates.
    const [rows] =
      await connection.execute<HandoverCertificateRow[]>(
        `${CERTIFICATE_SELECT}
         WHERE id = ?
         LIMIT 1
         FOR UPDATE`,
        [id],
      );

    const existing = rows[0];

    if (!existing) {
      await connection.rollback();
      transactionStarted = false;

      return NextResponse.json(
        { error: "Handover Certificate not found." },
        { status: 404 },
      );
    }

    // -----------------------------------------------
    // ACCESS VALIDATION
    // -----------------------------------------------

    if (
      access.role === "auditor" &&
      String(existing.employee_id) !== access.employeeId
    ) {
      await connection.rollback();
      transactionStarted = false;

      return NextResponse.json(
        {
          error:
            "You cannot edit another employee's handover certificate.",
        },
        { status: 403 },
      );
    }

    const existingStatus = String(
      existing.status,
    ).toUpperCase();

    if (
      access.role === "auditor" &&
      existingStatus !== "DRAFT"
    ) {
      await connection.rollback();
      transactionStarted = false;

      return NextResponse.json(
        {
          error:
            "Only draft handover certificates can be edited by employees.",
        },
        { status: 403 },
      );
    }

    // -----------------------------------------------
    // PRESERVE OMITTED DATA
    // -----------------------------------------------

    const formData =
      body.formData === undefined
        ? parseObject(existing.form_data)
        : parseObject(body.formData);

    const evidence =
      body.evidence === undefined
        ? parseObject(existing.evidence)
        : parseObject(body.evidence);

    const signatures =
      body.signatures === undefined
        ? parseObject(existing.signatures)
        : parseObject(body.signatures);

    // -----------------------------------------------
    // FIND PREVIOUSLY ATTACHED LOCAL EVIDENCE FILES
    // -----------------------------------------------

    const [previousFiles] =
      await connection.execute<RemovedEvidenceFileRow[]>(
        `SELECT id, storage_name
         FROM report_files
         WHERE report_type = 'handover'
           AND report_id = ?
           AND status = 'ATTACHED'
         FOR UPDATE`,
        [id],
      );

    // -----------------------------------------------
    // COLLECT SUBMITTED EVIDENCE FILE IDS
    // -----------------------------------------------

    const submittedFileIds =
      collectLocalEvidenceFileIds(evidence);

    // -----------------------------------------------
    // ATTACH NEW EVIDENCE FILES
    // -----------------------------------------------

    await attachEvidenceFiles(connection, {
      evidence,
      reportType: "handover",
      reportId: id,
      uploaderRole: access.role,
      uploaderId:
        access.role === "admin"
          ? "ADMIN"
          : access.employeeId,
      allowNewFiles: existingStatus === "DRAFT",
    });

    // -----------------------------------------------
    // IDENTIFY REMOVED EVIDENCE FILES
    // -----------------------------------------------

    removedEvidenceFiles = previousFiles.filter(
      (file) =>
        !submittedFileIds.has(file.id.toLowerCase()),
    );

    console.log(
      `[Handover Certificate] Certificate ${id}: found ${removedEvidenceFiles.length} removed evidence file(s).`,
    );

    // -----------------------------------------------
    // UPDATE CERTIFICATE
    // -----------------------------------------------

    await connection.execute<ResultSetHeader>(
      `UPDATE handover_certificates
       SET
         form_data = ?,
         evidence = ?,
         signatures = ?,
         updated_at = UTC_TIMESTAMP(3)
       WHERE id = ?`,
      [
        JSON.stringify(formData),
        JSON.stringify(evidence),
        JSON.stringify(signatures),
        id,
      ],
    );

    // -----------------------------------------------
    // READ UPDATED CERTIFICATE
    // -----------------------------------------------

    const [updatedRows] =
      await connection.execute<HandoverCertificateRow[]>(
        `${CERTIFICATE_SELECT}
         WHERE id = ?
         LIMIT 1`,
        [id],
      );

    if (!updatedRows[0]) {
      throw new Error(
        "Updated handover certificate could not be retrieved.",
      );
    }

    const updatedCertificate = mapHandoverCertificate(
      updatedRows[0],
    );

    // -----------------------------------------------
    // COMMIT TRANSACTION
    // -----------------------------------------------

    await connection.commit();
    transactionStarted = false;

    console.log(
      `[Handover Certificate] Certificate ${id} updated successfully.`,
    );

    // Release connection before filesystem cleanup.
    connection.release();
    connection = undefined;

    // -----------------------------------------------
    // CLEAN UP REMOVED EVIDENCE FILES
    // -----------------------------------------------

    let deletedFiles = 0;
    let cleanupPending = 0;

    const uploadDir = process.env.UPLOAD_DIR;

    if (!uploadDir || !path.isAbsolute(uploadDir)) {
      console.error(
        "[Handover Certificate] UPLOAD_DIR is missing or is not an absolute path.",
      );

      cleanupPending = removedEvidenceFiles.length;
    } else {
      const resolvedUploadDir = path.resolve(uploadDir);

      for (const file of removedEvidenceFiles) {
        const fileName = file.storage_name;

        console.log(
          `[Handover Certificate] Processing removed file: ${fileName} (ID: ${file.id}).`,
        );

        try {
          // Validate storage filename.
          if (
            !fileName ||
            fileName !== path.basename(fileName) ||
            fileName === "." ||
            fileName === ".."
          ) {
            throw new Error(
              `Invalid storage filename for report file ${file.id}`,
            );
          }

          const filePath = path.resolve(
            resolvedUploadDir,
            fileName,
          );

          // Only allow files directly inside UPLOAD_DIR.
          if (path.dirname(filePath) !== resolvedUploadDir) {
            throw new Error(
              `Invalid storage path for report file ${file.id}`,
            );
          }

          let physicalFileDeleted = false;

          try {
            await unlink(filePath);
            physicalFileDeleted = true;

            console.log(
              `[Handover Certificate] Physical file deleted: ${fileName}.`,
            );
          } catch (error) {
            const isMissingFile =
              error instanceof Error &&
              (error as NodeJS.ErrnoException).code === "ENOENT";

            if (!isMissingFile) {
              throw error;
            }

            console.warn(
              `[Handover Certificate] Physical file already missing: ${fileName}.`,
            );
          }

          // Delete metadata only after physical file is gone.
          const [metadataResult] =
            await db.execute<ResultSetHeader>(
              `DELETE FROM report_files
               WHERE id = ?
                 AND report_type = 'handover'
                 AND report_id = ?
                 AND status = 'ATTACHED'`,
              [file.id, id],
            );

          if (metadataResult.affectedRows > 0) {
            deletedFiles++;

            console.log(
              `[Handover Certificate] Metadata deleted for: ${fileName}.`,
            );
          } else {
            cleanupPending++;

            console.warn(
              `[Handover Certificate] Metadata row was not deleted for: ${fileName}.`,
            );
          }

          if (!physicalFileDeleted) {
            console.log(
              `[Handover Certificate] Missing physical file handled successfully: ${fileName}.`,
            );
          }
        } catch (error) {
          cleanupPending++;

          console.error(
            `[Handover Certificate] Failed to clean up removed file: ${fileName} (ID: ${file.id}).`,
            error,
          );
        }
      }
    }

    console.log(
      `[Handover Certificate] Evidence cleanup completed for ${id}. Metadata rows deleted: ${deletedFiles}, pending cleanup: ${cleanupPending}.`,
    );

    // -----------------------------------------------
    // RESPONSE
    // -----------------------------------------------

    return NextResponse.json({
      ...updatedCertificate,
      evidenceCleanup: {
        deleted: deletedFiles,
        pending: cleanupPending,
      },
    });
  } catch (error) {
    if (connection && transactionStarted) {
      try {
        await connection.rollback();
      } catch (rollbackError) {
        console.error(
          "Handover Certificate update rollback error:",
          rollbackError,
        );
      }
    }

    console.error(
      "Update handover certificate error:",
      error,
    );

    return NextResponse.json(
      { error: "Failed to update handover certificate." },
      { status: 500 },
    );
  } finally {
    connection?.release();
  }
}


// ----------------------------------------------------
// DELETE /api/handover-certificates/[id]
//
// Only DRAFT certificates can be deleted.
// Employees may delete only their own drafts.
// Admins may delete any draft.
// ----------------------------------------------------

// export async function DELETE(
//   _request: Request,
//   { params }: RouteContext,
// ) {
//   try {
//     const { id } = await params;

//     const access = await getAccessContext();

//     if ("error" in access) {
//       return access.error;
//     }

//     const db = getDatabase();

//     const [rows] = await db.execute<
//       (RowDataPacket & {
//         id: string;
//         employee_id: string;
//         status: string;
//       })[]
//     >(
//       `SELECT id, employee_id, status
//        FROM handover_certificates
//        WHERE id = ?
//        LIMIT 1`,
//       [id],
//     );

//     const certificate = rows[0];

//     if (!certificate) {
//       return NextResponse.json(
//         { error: "Handover Certificate not found." },
//         { status: 404 },
//       );
//     }

//     if (
//       access.role === "auditor" &&
//       String(certificate.employee_id) !== access.employeeId
//     ) {
//       return NextResponse.json(
//         {
//           error:
//             "You cannot delete another employee's handover certificate.",
//         },
//         { status: 403 },
//       );
//     }

//     if (
//       String(certificate.status).toUpperCase() !== "DRAFT"
//     ) {
//       return NextResponse.json(
//         {
//           error:
//             "Only draft handover certificates can be deleted.",
//         },
//         { status: 403 },
//       );
//     }

//     const [result] =
//       await db.execute<ResultSetHeader>(
//         `DELETE FROM handover_certificates
//          WHERE id = ?
//            AND UPPER(status) = 'DRAFT'
//            AND (
//              ? = 1
//              OR employee_id = ?
//            )`,
//         [
//           id,
//           access.role === "admin" ? 1 : 0,
//           access.role === "auditor"
//             ? access.employeeId
//             : "",
//         ],
//       );

//     if (result.affectedRows === 0) {
//       return NextResponse.json(
//         {
//           error:
//             "Draft handover certificate could not be deleted.",
//         },
//         { status: 409 },
//       );
//     }

//     return NextResponse.json({
//       success: true,
//       message:
//         "Draft handover certificate deleted successfully.",
//     });
//   } catch (error) {
//     console.error(
//       "Delete handover certificate error:",
//       error,
//     );

//     return NextResponse.json(
//       { error: "Failed to delete handover certificate." },
//       { status: 500 },
//     );
//   }
// }

export async function DELETE(_request: Request, { params }: RouteContext) {
  let connection: PoolConnection | undefined;
  let transactionStarted = false;

  try {
    const { id } = await params;
    const access = await getAccessContext();

    if ("error" in access) return access.error;

    const db = getDatabase();
    connection = await db.getConnection();

    await connection.beginTransaction();
    transactionStarted = true;

    // Lock the certificate so it cannot be changed or deleted concurrently.
    const [rows] = await connection.execute<
      (RowDataPacket & {
        id: string;
        employee_id: string;
        status: string;
      })[]
    >(
      `SELECT id, employee_id, status
       FROM handover_certificates
       WHERE id = ?
       LIMIT 1
       FOR UPDATE`,
      [id],
    );

    const certificate = rows[0];

    if (!certificate) {
      await connection.rollback();
      transactionStarted = false;

      return NextResponse.json(
        { error: "Handover Certificate not found." },
        { status: 404 },
      );
    }

    // Employees can delete only their own certificates.
    if (
      access.role === "auditor" &&
      String(certificate.employee_id) !== access.employeeId
    ) {
      await connection.rollback();
      transactionStarted = false;

      return NextResponse.json(
        {
          error: "You cannot delete another employee's Handover Certificate.",
        },
        { status: 403 },
      );
    }

    // Only drafts can be deleted.
    if (String(certificate.status).toUpperCase() !== "DRAFT") {
      await connection.rollback();
      transactionStarted = false;

      return NextResponse.json(
        {
          error: "Only draft Handover Certificates can be deleted.",
        },
        { status: 403 },
      );
    }

    // Get all locally stored evidence files attached to this certificate.
    const [files] = await connection.execute<AttachedFileRow[]>(
      `SELECT id, storage_name
       FROM report_files
       WHERE report_type = 'handover'
         AND report_id = ?
         AND status = 'ATTACHED'
       FOR UPDATE`,
      [id],
    );

    console.log(
      `[Handover Certificate] Deleting certificate ${id}. Found ${files.length} attached evidence file(s).`,
    );

    // Delete the certificate inside the transaction.
    const whereClause =
      access.role === "admin"
        ? "id = ? AND UPPER(status) = 'DRAFT'"
        : "id = ? AND employee_id = ? AND UPPER(status) = 'DRAFT'";

    const queryParams =
      access.role === "admin" ? [id] : [id, access.employeeId];

    const [deleteResult] = await connection.execute<ResultSetHeader>(
      `DELETE FROM handover_certificates
       WHERE ${whereClause}`,
      queryParams,
    );

    if (deleteResult.affectedRows === 0) {
      await connection.rollback();
      transactionStarted = false;

      return NextResponse.json(
        {
          error: "Draft Handover Certificate could not be deleted.",
        },
        { status: 403 },
      );
    }

    await connection.commit();
    transactionStarted = false;

    console.log(
      `[Handover Certificate] Certificate ${id} deleted from database successfully.`,
    );

    // Release the database connection before filesystem cleanup.
    connection.release();
    connection = undefined;

    // Delete physical files first, then their metadata.
    let deletedFiles = 0;
    let cleanupPending = 0;

    const uploadDir = process.env.UPLOAD_DIR;

    if (!uploadDir || !path.isAbsolute(uploadDir)) {
      console.error(
        "[Handover Certificate] UPLOAD_DIR is missing or is not an absolute path.",
      );

      cleanupPending = files.length;

      for (const file of files) {
        console.error(
          `[Handover Certificate] Cleanup pending: ${file.original_name ?? file.storage_name} (ID: ${file.id}).`,
        );
      }
    } else {
      const resolvedUploadDir = path.resolve(uploadDir);

      for (const file of files) {
        const fileName = file.storage_name;

        console.log(
          `[Handover Certificate] Processing file: ${fileName} (ID: ${file.id}).`,
        );

        try {
          const filePath = path.resolve(
            resolvedUploadDir,
            fileName,
          );

          // Only allow files directly inside UPLOAD_DIR.
          if (path.dirname(filePath) !== resolvedUploadDir) {
            throw new Error(
              `Invalid storage path for report file ${file.id}`,
            );
          }

          let physicalFileDeleted = false;

          try {
            await unlink(filePath);
            physicalFileDeleted = true;

            console.log(
              `[Handover Certificate] Physical file deleted: ${fileName}.`,
            );
          } catch (error) {
            const isMissingFile =
              error instanceof Error &&
              (error as NodeJS.ErrnoException).code === "ENOENT";

            // A missing physical file is already effectively deleted.
            if (!isMissingFile) {
              throw error;
            }

            console.warn(
              `[Handover Certificate] Physical file already missing: ${fileName}. Removing metadata.`,
            );
          }

          // Remove metadata only after the physical file is gone.
          const [metadataResult] = await db.execute<ResultSetHeader>(
            `DELETE FROM report_files
             WHERE id = ?
               AND report_type = 'handover'
               AND report_id = ?
               AND status = 'ATTACHED'`,
            [file.id, id],
          );

          if (metadataResult.affectedRows > 0) {
            deletedFiles++;

            console.log(
              `[Handover Certificate] Metadata deleted for: ${fileName}.`,
            );
          } else {
            cleanupPending++;

            console.warn(
              `[Handover Certificate] Metadata row was not deleted for: ${fileName}.`,
            );
          }

          if (!physicalFileDeleted) {
            console.log(
              `[Handover Certificate] Missing physical file handled successfully: ${fileName}.`,
            );
          }
        } catch (error) {
          cleanupPending++;

          console.error(
            `[Handover Certificate] Failed to clean up file: ${fileName} (ID: ${file.id}).`,
            error,
          );
        }
      }
    }

    console.log(
      `[Handover Certificate] Cleanup completed for ${id}. Metadata rows deleted: ${deletedFiles}, pending cleanup: ${cleanupPending}.`,
    );

    return NextResponse.json({
      success: true,
      message: "Draft Handover Certificate deleted successfully.",
      deletedFiles,
      cleanupPending,
    });
  } catch (error) {
    if (connection && transactionStarted) {
      try {
        await connection.rollback();
      } catch (rollbackError) {
        console.error(
          "Handover Certificate delete rollback error:",
          rollbackError,
        );
      }
    }

    console.error("Delete Handover Certificate error:", error);

    return NextResponse.json(
      { error: "Failed to delete Handover Certificate." },
      { status: 500 },
    );
  } finally {
    connection?.release();
  }
}
