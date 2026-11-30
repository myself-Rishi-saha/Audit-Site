
import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { jwtVerify } from "jose";
import type {
  RowDataPacket,
  ResultSetHeader,
  PoolConnection,
} from "mysql2/promise";
import { unlink } from "fs/promises";
import path from "path";
import { getDatabase } from "@/lib/db";
import {
  attachEvidenceFiles,
  collectLocalEvidenceFileIds,
} from "@/lib/report-files";

const EMPLOYEE_COOKIE = "auditdesk_session";
const ADMIN_COOKIE = "auditdesk_admin_session";

type RouteContext = {
  params: Promise<{ id: string }>;
};
type RemovedEvidenceFileRow = RowDataPacket & {
  id: string;
  storage_name: string;
};
type EmployeeRow = RowDataPacket & {
  id: string;
  role: string;
  is_active: number | boolean;
  can_access_audit: number | boolean;
};
interface AttachedFileRow extends RowDataPacket {
  id: string;
  storage_name: string;
}
type AuditRow = RowDataPacket & {
  id: string;
  employee_id: string;
  employee_name: string;
  template_id: string | null;
  template_snapshot: unknown;
  customer_id: string | null;
  customer_name: string | null;
  customer_address: string | null;
  customer_gst_no: string | null;
customer_contact_number: string | null;
  form_data: unknown;
  evidence: unknown;
  signatures: unknown;
  status: string;
  score: number | string | null;
  created_at: string | Date;
  updated_at: string | Date;
  submitted_at: string | Date | null;
};

function getAuthSecret() {
  const secret = process.env.AUTH_SECRET;
  if (!secret) throw new Error("AUTH_SECRET is not configured");
  return new TextEncoder().encode(secret);
}

function isEnabled(value: number | boolean | null | undefined) {
  return value === true || value === 1;
}

function parseJson(value: unknown, fallback: unknown = {}) {
  if (value == null) return fallback;

  if (typeof value === "string") {
    try {
      return JSON.parse(value);
    } catch {
      return fallback;
    }
  }

  return value;
}

function toIsoString(value: string | Date | null | undefined): string | null {
  if (value == null) return null;
  if (value instanceof Date) return value.toISOString();

  const normalized = value.includes("T")
    ? value
    : `${value.replace(" ", "T")}Z`;

  const date = new Date(normalized);
  return Number.isNaN(date.getTime()) ? value : date.toISOString();
}

function mapAudit(row: AuditRow) {
  const snapshot = parseJson(row.template_snapshot, null);
  const templateSnapshot =
    snapshot &&
    typeof snapshot === "object" &&
    !Array.isArray(snapshot)
      ? snapshot
      : {
          id: row.template_id || "audit",
          type: "AUDIT",
          title: "Audit",
          sections: [],
        };

  const objectOrEmpty = (value: unknown) => {
    const parsed = parseJson(value);
    return parsed &&
      typeof parsed === "object" &&
      !Array.isArray(parsed)
      ? parsed
      : {};
  };

  return {
    id: String(row.id),
    employeeId: String(row.employee_id),
    employeeName: String(row.employee_name),
    customerId: row.customer_id == null ? null : String(row.customer_id),
    customerName: row.customer_name == null ? null : String(row.customer_name),
    customerAddress:
      row.customer_address == null ? null : String(row.customer_address),
      customerGstNo:
  row.customer_gst_no == null ? null : String(row.customer_gst_no),

customerContactNumber:
  row.customer_contact_number == null
    ? null
    : String(row.customer_contact_number),
    templateId: String(row.template_id || ""),
    templateSnapshot,
    template: templateSnapshot,
    formData: objectOrEmpty(row.form_data),
    evidence: objectOrEmpty(row.evidence),
    signatures: objectOrEmpty(row.signatures),
    status: String(row.status || "").toUpperCase(),
    score: row.score == null ? null : Number(row.score),
    createdAt: toIsoString(row.created_at),
    updatedAt: toIsoString(row.updated_at),
    submittedAt: toIsoString(row.submitted_at),
  };
}

async function getAccessContext() {
  const cookieStore = await cookies();
  const adminToken = cookieStore.get(ADMIN_COOKIE)?.value;
  const employeeToken = cookieStore.get(EMPLOYEE_COOKIE)?.value;

  if (adminToken) {
    try {
      const { payload } = await jwtVerify(adminToken, getAuthSecret());

      if (!payload.id || payload.role !== "admin") {
        return {
          error: NextResponse.json(
            { error: "Unauthorized." },
            { status: 401 },
          ),
        };
      }

      return { role: "admin" as const };
    } catch {
      return {
        error: NextResponse.json(
          { error: "Invalid or expired admin session." },
          { status: 401 },
        ),
      };
    }
  }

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
    const result = await jwtVerify(employeeToken, getAuthSecret());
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

  const db = getDatabase();
  const [employees] = await db.execute<EmployeeRow[]>(
    `SELECT id, role, is_active, can_access_audit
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
        { error: "Your employee account is inactive or unauthorized." },
        { status: 403 },
      ),
    };
  }

  if (!isEnabled(employee.can_access_audit)) {
    return {
      error: NextResponse.json(
        { error: "You do not have permission to access audit reports." },
        { status: 403 },
      ),
    };
  }

  return {
    role: "auditor" as const,
    employeeId: String(employee.id),
  };
}

async function findAudit(id: string) {
  const db = getDatabase();

  // const [rows] = await db.execute<AuditRow[]>(
  //   `SELECT
  //      id, employee_id, employee_name, template_id, template_snapshot,
  //      customer_id, customer_name, customer_address, form_data, evidence,
  //      signatures, status, score, created_at, updated_at, submitted_at
  //    FROM audits
  //    WHERE id = ?
  //    LIMIT 1`,
  //   [id],
  // );
const [rows] = await db.execute<AuditRow[]>(
  `SELECT
     id,
     employee_id,
     employee_name,
     template_id,
     template_snapshot,
     customer_id,
     customer_name,
     customer_address,
     customer_gst_no,
     customer_contact_number,
     form_data,
     evidence,
     signatures,
     status,
     score,
     created_at,
     updated_at,
     submitted_at
   FROM audits
   WHERE id = ?
   LIMIT 1`,
  [id],
);
  return rows[0] ?? null;
}

export async function GET(
  _request: Request,
  { params }: RouteContext,
) {
  try {
    const { id } = await params;
    const access = await getAccessContext();

    if (access.error) return access.error;

    const audit = await findAudit(id);

    if (!audit) {
      return NextResponse.json(
        { error: "Audit not found." },
        { status: 404 },
      );
    }

    if (
      access.role === "auditor" &&
      audit.employee_id !== access.employeeId
    ) {
      return NextResponse.json(
        { error: "You cannot access another employee's audit." },
        { status: 403 },
      );
    }

    return NextResponse.json(mapAudit(audit));
  } catch (error) {
    console.error("Get audit error:", error);

    return NextResponse.json(
      { error: "Failed to get audit." },
      { status: 500 },
    );
  }
}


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

    if (access.error) return access.error;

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

    // Lock audit to prevent concurrent updates.
    const [rows] = await connection.execute<AuditRow[]>(
      `SELECT
         id,
         employee_id,
         employee_name,
         template_id,
         template_snapshot,
         customer_id,
         customer_name,
         customer_address,
         customer_gst_no,
         customer_contact_number,
         form_data,
         evidence,
         signatures,
         status,
         score,
         created_at,
         updated_at,
         submitted_at
       FROM audits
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
        { error: "Audit not found." },
        { status: 404 },
      );
    }

    // -----------------------------------------------
    // ACCESS VALIDATION
    // -----------------------------------------------

    const existingStatus = String(
      existing.status,
    ).toUpperCase();

    if (
      access.role === "auditor" &&
      String(existing.employee_id) !== access.employeeId
    ) {
      await connection.rollback();
      transactionStarted = false;

      return NextResponse.json(
        { error: "You cannot edit another employee's audit." },
        { status: 403 },
      );
    }

    if (
      access.role === "auditor" &&
      existingStatus !== "DRAFT"
    ) {
      await connection.rollback();
      transactionStarted = false;

      return NextResponse.json(
        { error: "Only draft audits can be edited by employees." },
        { status: 403 },
      );
    }

    // -----------------------------------------------
    // PRESERVE OMITTED DATA
    // -----------------------------------------------

    const formData =
      body.formData === undefined
        ? parseJson(existing.form_data)
        : body.formData;

    const evidence =
      body.evidence === undefined
        ? parseJson(existing.evidence)
        : body.evidence;

    const signatures =
      body.signatures === undefined
        ? parseJson(existing.signatures)
        : body.signatures;

    // -----------------------------------------------
    // FIND PREVIOUSLY ATTACHED LOCAL EVIDENCE FILES
    // -----------------------------------------------

    const [previousFiles] =
      await connection.execute<RemovedEvidenceFileRow[]>(
        `SELECT id, storage_name
         FROM report_files
         WHERE report_type = 'audit'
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
      reportType: "audit",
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
      `[Audit] Audit ${id}: found ${removedEvidenceFiles.length} removed evidence file(s).`,
    );

    // -----------------------------------------------
    // UPDATE AUDIT
    // -----------------------------------------------

    await connection.execute<ResultSetHeader>(
      `UPDATE audits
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
    // READ UPDATED AUDIT
    // -----------------------------------------------

    const [updatedRows] = await connection.execute<AuditRow[]>(
      `SELECT
         id,
         employee_id,
         employee_name,
         template_id,
         template_snapshot,
         customer_id,
         customer_name,
         customer_address,
         customer_gst_no,
         customer_contact_number,
         form_data,
         evidence,
         signatures,
         status,
         score,
         created_at,
         updated_at,
         submitted_at
       FROM audits
       WHERE id = ?
       LIMIT 1`,
      [id],
    );

    if (!updatedRows[0]) {
      throw new Error(
        "Audit could not be reloaded after updating.",
      );
    }

    const updatedAudit = mapAudit(updatedRows[0]);

    // -----------------------------------------------
    // COMMIT TRANSACTION
    // -----------------------------------------------

    await connection.commit();
    transactionStarted = false;

    console.log(`[Audit] Audit ${id} updated successfully.`);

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
        "[Audit] UPLOAD_DIR is missing or is not an absolute path.",
      );

      cleanupPending = removedEvidenceFiles.length;
    } else {
      const resolvedUploadDir = path.resolve(uploadDir);

      for (const file of removedEvidenceFiles) {
        const fileName = file.storage_name;

        console.log(
          `[Audit] Processing removed file: ${fileName} (ID: ${file.id}).`,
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
              `[Audit] Physical file deleted: ${fileName}.`,
            );
          } catch (error) {
            const isMissingFile =
              error instanceof Error &&
              (error as NodeJS.ErrnoException).code === "ENOENT";

            if (!isMissingFile) {
              throw error;
            }

            console.warn(
              `[Audit] Physical file already missing: ${fileName}.`,
            );
          }

          // Delete metadata only after physical file is gone.
          const [metadataResult] =
            await db.execute<ResultSetHeader>(
              `DELETE FROM report_files
               WHERE id = ?
                 AND report_type = 'audit'
                 AND report_id = ?
                 AND status = 'ATTACHED'`,
              [file.id, id],
            );

          if (metadataResult.affectedRows > 0) {
            deletedFiles++;

            console.log(
              `[Audit] Metadata deleted for: ${fileName}.`,
            );
          } else {
            cleanupPending++;

            console.warn(
              `[Audit] Metadata row was not deleted for: ${fileName}.`,
            );
          }

          if (!physicalFileDeleted) {
            console.log(
              `[Audit] Missing physical file handled successfully: ${fileName}.`,
            );
          }
        } catch (error) {
          cleanupPending++;

          console.error(
            `[Audit] Failed to clean up removed file: ${fileName} (ID: ${file.id}).`,
            error,
          );
        }
      }
    }

    console.log(
      `[Audit] Evidence cleanup completed for ${id}. Metadata rows deleted: ${deletedFiles}, pending cleanup: ${cleanupPending}.`,
    );

    // -----------------------------------------------
    // RESPONSE
    // -----------------------------------------------

    return NextResponse.json({
      ...updatedAudit,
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
          "Audit update rollback error:",
          rollbackError,
        );
      }
    }

    console.error("Update audit error:", error);

    return NextResponse.json(
      { error: "Failed to update audit." },
      { status: 500 },
    );
  } finally {
    connection?.release();
  }
}

// export async function PUT(
//   request: Request,
//   { params }: RouteContext,
// ) {
//   try {
//     const { id } = await params;
//     const access = await getAccessContext();

//     if (access.error) return access.error;

//     const existing = await findAudit(id);

//     if (!existing) {
//       return NextResponse.json(
//         { error: "Audit not found." },
//         { status: 404 },
//       );
//     }

//     if (
//       access.role === "auditor" &&
//       existing.employee_id !== access.employeeId
//     ) {
//       return NextResponse.json(
//         { error: "You cannot edit another employee's audit." },
//         { status: 403 },
//       );
//     }

//     if (
//       access.role === "auditor" &&
//       String(existing.status).toUpperCase() !== "DRAFT"
//     ) {
//       return NextResponse.json(
//         { error: "Only draft audits can be edited by employees." },
//         { status: 403 },
//       );
//     }

//     const body = await request.json();

//     const formData = body.formData ?? parseJson(existing.form_data);
//     const evidence = body.evidence ?? parseJson(existing.evidence);
//     const signatures = body.signatures ?? parseJson(existing.signatures);

//     const db = getDatabase();

//     // Only update editable content. Preserve employee, customer,
//     // template, score, and status.
//     const ownershipCondition =
//       access.role === "auditor"
//         ? " AND employee_id = ? AND UPPER(status) = 'DRAFT'"
//         : "";

//     const updateParams: (string | number)[] =
//       access.role === "auditor"
//         ? [
//             JSON.stringify(formData),
//             JSON.stringify(evidence),
//             JSON.stringify(signatures),
//             id,
//             access.employeeId,
//           ]
//         : [
//             JSON.stringify(formData),
//             JSON.stringify(evidence),
//             JSON.stringify(signatures),
//             id,
//           ];

//     const [result] = await db.execute<ResultSetHeader>(
//       `UPDATE audits
//        SET form_data = ?,
//            evidence = ?,
//            signatures = ?,
//            updated_at = UTC_TIMESTAMP()
//        WHERE id = ?
//        ${ownershipCondition}`,
//       updateParams,
//     );

//     if (result.affectedRows === 0) {
//       // A matching draft can report zero affected rows if values did
//       // not change. Re-read and verify authorization/status.
//       const latest = await findAudit(id);

//       if (!latest) {
//         return NextResponse.json(
//           { error: "Audit not found." },
//           { status: 404 },
//         );
//       }

//       if (
//         access.role === "auditor" &&
//         (latest.employee_id !== access.employeeId ||
//           String(latest.status).toUpperCase() !== "DRAFT")
//       ) {
//         return NextResponse.json(
//           { error: "Audit could not be updated." },
//           { status: 403 },
//         );
//       }
//     }

//     const updated = await findAudit(id);

//     if (!updated) {
//       return NextResponse.json(
//         { error: "Audit could not be reloaded after updating." },
//         { status: 500 },
//       );
//     }

//     return NextResponse.json(mapAudit(updated));
//   } catch (error) {
//     console.error("Update audit error:", error);

//     return NextResponse.json(
//       { error: "Failed to update audit." },
//       { status: 500 },
//     );
//   }
// }


export async function DELETE(
  _request: Request,
  { params }: RouteContext,
) {
  let connection;

  try {
    const { id } = await params;
    const access = await getAccessContext();

    if (access.error) return access.error;

    const db = getDatabase();
    connection = await db.getConnection();

    let attachedFiles: AttachedFileRow[] = [];

    await connection.beginTransaction();

    // Lock the audit so another operation cannot modify or delete it
    // while this deletion is in progress.
    const [auditRows] = await connection.execute<AuditRow[]>(
      `SELECT
         id,
         employee_id,
         employee_name,
         template_id,
         template_snapshot,
         customer_id,
         customer_name,
         customer_address,
         customer_gst_no,
         customer_contact_number,
         form_data,
         evidence,
         signatures,
         status,
         score,
         created_at,
         updated_at,
         submitted_at
       FROM audits
       WHERE id = ?
       FOR UPDATE`,
      [id],
    );

    const audit = auditRows[0];

    if (!audit) {
      await connection.rollback();

      return NextResponse.json(
        { error: "Audit not found." },
        { status: 404 },
      );
    }

    if (
      access.role === "auditor" &&
      audit.employee_id !== access.employeeId
    ) {
      await connection.rollback();

      return NextResponse.json(
        { error: "You cannot delete another employee's audit." },
        { status: 403 },
      );
    }

    if (String(audit.status).toUpperCase() !== "DRAFT") {
      await connection.rollback();

      return NextResponse.json(
        { error: "Only draft audits can be deleted." },
        { status: 403 },
      );
    }

    // Get only files attached to this particular audit.
    const [fileRows] = await connection.execute<AttachedFileRow[]>(
      `SELECT id, storage_name
       FROM report_files
       WHERE report_type = 'audit'
         AND report_id = ?
         AND status = 'ATTACHED'
       FOR UPDATE`,
      [id],
    );

    attachedFiles = fileRows;

    // Delete the audit, preserving the existing ownership restrictions.
    const ownershipCondition =
      access.role === "auditor"
        ? " AND employee_id = ?"
        : "";

    const deleteParams: string[] =
      access.role === "auditor"
        ? [id, access.employeeId]
        : [id];

    const [deleteResult] = await connection.execute<ResultSetHeader>(
      `DELETE FROM audits
       WHERE id = ?
         AND UPPER(status) = 'DRAFT'
         ${ownershipCondition}`,
      deleteParams,
    );

    if (deleteResult.affectedRows !== 1) {
      await connection.rollback();

      return NextResponse.json(
        { error: "Draft could not be deleted." },
        { status: 403 },
      );
    }

    // Commit the report deletion before deleting physical files.
    await connection.commit();

    // Release the database connection before filesystem operations.
    connection.release();
    connection = null;

    // Delete the physical files and their metadata.
    let cleanupPending = 0;

    const uploadDir = process.env.UPLOAD_DIR;

    if (!uploadDir || !path.isAbsolute(uploadDir)) {
      console.error(
        "UPLOAD_DIR is missing or invalid. Evidence cleanup is pending.",
      );

      cleanupPending = attachedFiles.length;
    } else {
      const resolvedUploadDir = path.resolve(uploadDir);

      for (const file of attachedFiles) {
        try {
          // Prevent path traversal through storage_name.
          const filePath = path.resolve(
            resolvedUploadDir,
            file.storage_name,
          );

          if (path.dirname(filePath) !== resolvedUploadDir) {
            throw new Error("Invalid evidence storage path.");
          }

          try {
            await unlink(filePath);
          } catch (error) {
            // If the file is already missing, its cleanup is complete.
            if (
              !(
                error instanceof Error &&
                "code" in error &&
                error.code === "ENOENT"
              )
            ) {
              throw error;
            }
          }

          // Delete metadata only after the physical file is gone.
          const [metadataResult] =
            await db.execute<ResultSetHeader>(
              `DELETE FROM report_files
               WHERE id = ?
                 AND report_type = 'audit'
                 AND report_id = ?
                 AND status = 'ATTACHED'`,
              [file.id, id],
            );

          if (metadataResult.affectedRows !== 1) {
            cleanupPending++;

            console.error(
              "Evidence metadata cleanup failed:",
              file.id,
            );
          }
        } catch (error) {
          cleanupPending++;

          console.error(
            "Physical evidence cleanup failed:",
            file.id,
            error,
          );
        }
      }
    }

    return NextResponse.json({
      success: true,
      message:
        cleanupPending === 0
          ? "Draft and associated evidence deleted successfully."
          : "Draft deleted successfully. Some evidence files require cleanup.",
      deletedFiles: attachedFiles.length - cleanupPending,
      cleanupPending,
    });
  } catch (error) {
    if (connection) {
      try {
        await connection.rollback();
      } catch (rollbackError) {
        console.error("Draft deletion rollback failed:", rollbackError);
      }
    }

    console.error("Delete audit error:", error);

    return NextResponse.json(
      { error: "Failed to delete draft." },
      { status: 500 },
    );
  } finally {
    connection?.release();
  }
}

// export async function DELETE(
//   _request: Request,
//   { params }: RouteContext,
// ) {
//   try {
//     const { id } = await params;
//     const access = await getAccessContext();

//     if (access.error) return access.error;

//     const audit = await findAudit(id);

//     if (!audit) {
//       return NextResponse.json(
//         { error: "Audit not found." },
//         { status: 404 },
//       );
//     }

//     if (
//       access.role === "auditor" &&
//       audit.employee_id !== access.employeeId
//     ) {
//       return NextResponse.json(
//         { error: "You cannot delete another employee's audit." },
//         { status: 403 },
//       );
//     }

//     if (String(audit.status).toUpperCase() !== "DRAFT") {
//       return NextResponse.json(
//         { error: "Only draft audits can be deleted." },
//         { status: 403 },
//       );
//     }

//     const db = getDatabase();

//     const ownershipCondition =
//       access.role === "auditor"
//         ? " AND employee_id = ?"
//         : "";

//     const deleteParams: string[] =
//       access.role === "auditor"
//         ? [id, access.employeeId]
//         : [id];

//     const [result] = await db.execute<ResultSetHeader>(
//       `DELETE FROM audits
//        WHERE id = ?
//          AND UPPER(status) = 'DRAFT'
//          ${ownershipCondition}`,
//       deleteParams,
//     );

//     if (result.affectedRows === 0) {
//       return NextResponse.json(
//         { error: "Draft could not be deleted." },
//         { status: 403 },
//       );
//     }

//     return NextResponse.json({
//       success: true,
//       message: "Draft deleted successfully.",
//     });
//   } catch (error) {
//     console.error("Delete audit error:", error);

//     return NextResponse.json(
//       { error: "Failed to delete draft." },
//       { status: 500 },
//     );
//   }
// }
