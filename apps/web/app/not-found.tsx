import Link from "next/link";
export default function NotFound() {
  return (
    <div className="shell py-24">
      <h1 className="text-3xl font-semibold">This cell is empty</h1>
      <p className="mt-3 max-w-[52ch] text-muted">No page or token lives at this address. If you followed a token link, check that the token is paired to $HIVE.</p>
      <Link href="/explore" className="btn btn-quiet mt-8">Go to Explore</Link>
    </div>
  );
}
