import { cn } from "@/lib/utils"

// 骨架占位块：脉冲动画的圆角灰块
function Skeleton({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  "use memo"
  return (
    <div
      className={cn("animate-pulse rounded-md bg-muted", className)}
      {...props}
    />
  )
}

export { Skeleton }
