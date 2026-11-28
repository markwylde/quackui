import { IMAGE_TYPES, MAX_IMAGE_BYTES, MAX_IMAGE_SIDE, type ReportImage } from "@quackui/shared";
import { useMutation } from "@tanstack/react-query";
import { useId, useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogActions } from "@/components/ui/dialog";
import { ApiError, api } from "@/lib/api";

const MB = 1024 * 1024;

/** Picks and uploads an image to a report. The draft names it once it is stored. */
export function ImageUploadDialog({
  reportId,
  onDone,
  onClose,
}: {
  reportId: string;
  onDone: (image: ReportImage, fileName: string) => void;
  onClose: () => void;
}) {
  const id = useId();
  const [file, setFile] = useState<File | null>(null);
  const upload = useMutation({
    mutationFn: (f: File) => api.uploadReportImage(reportId, f),
    onSuccess: (image, f) => onDone(image, f.name),
  });
  const tooBig = !!file && file.size > MAX_IMAGE_BYTES;
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()} title="Upload an image">
      <div className="flex flex-col gap-3">
        <label htmlFor={id} className="font-medium text-fg-2">
          Image file
        </label>
        <input
          id={id}
          type="file"
          accept={IMAGE_TYPES.join(",")}
          onChange={(e) => {
            upload.reset();
            setFile(e.target.files?.[0] ?? null);
          }}
        />
        <p className="text-xs text-fg-3">
          PNG, JPEG or WebP, at most {MAX_IMAGE_BYTES / MB} MB and {MAX_IMAGE_SIDE.toLocaleString()}{" "}
          pixels per side. The file is stored as it is: details saved in it, such as where a photo
          was taken (EXIF), are kept and can be read by anyone who can view this report.
        </p>
        {tooBig && <Alert>This file is larger than {MAX_IMAGE_BYTES / MB} MB.</Alert>}
        {upload.error && (
          <Alert>
            {upload.error instanceof ApiError
              ? upload.error.message
              : "The image couldn’t be uploaded. Try again."}
          </Alert>
        )}
      </div>
      <DialogActions>
        <Button variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button
          disabled={!file || tooBig || upload.isPending}
          onClick={() => file && upload.mutate(file)}
        >
          {upload.isPending ? "Uploading…" : "Upload"}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
