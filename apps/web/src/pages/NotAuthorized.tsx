import { ShieldAlert } from "lucide-react";
import { Link } from "react-router";
import { Button } from "@/components/ui/button";

export function NotAuthorized() {
  return (
    <div className="mx-auto flex max-w-md flex-col items-center py-24 text-center">
      <div className="mb-4 rounded-full bg-red-50 p-3 text-red-600">
        <ShieldAlert className="size-6" />
      </div>
      <h1 className="text-lg font-semibold">You're not authorised to view this page</h1>
      <p className="mt-2 text-sm text-stone-500">
        This area is only available to QuackUI admins. Ask an admin if you need access.
      </p>
      <Button asChild variant="outline" className="mt-6">
        <Link to="/reports">Back to reports</Link>
      </Button>
    </div>
  );
}
