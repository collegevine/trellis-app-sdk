/*!
 * Adapted from the shadcn/ui Message, Bubble, Input Group, Item, and Button registry components.
 * https://github.com/shadcn-ui/ui/tree/main/apps/v4/registry/bases/base/ui
 *
 * MIT License
 * Copyright (c) 2023 shadcn
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
import type { ComponentProps, HTMLAttributes } from "react"

type Alignment = "start" | "end"
type BoxProps = ComponentProps<"div">

export function Message({ align = "start", ...props }: BoxProps & { align?: Alignment }) {
  return <div data-slot="message" data-align={align} {...props} />
}

export function MessageContent(props: BoxProps) {
  return <div data-slot="message-content" {...props} />
}

export function Bubble({
  align = "start", variant = "default", ...props
}: BoxProps & { align?: Alignment; variant?: "default" | "muted" | "outline" }) {
  return <div data-slot="bubble" data-align={align} data-variant={variant} {...props} />
}

export function BubbleContent(props: BoxProps) {
  return <div data-slot="bubble-content" {...props} />
}

type ButtonProps = ComponentProps<"button"> & { variant?: "default" | "outline" | "ghost" }

export function Button({ variant = "outline", type = "button", className, ...props }: ButtonProps) {
  const classes = className ? `trellis-agent-button ${className}` : "trellis-agent-button"
  return <button data-slot="button" data-variant={variant} type={type} className={classes} {...props} />
}

export function InputGroup(props: BoxProps) {
  return <div data-slot="input-group" role="group" {...props} />
}

export function InputGroupAddon({
  align = "block-end", ...props
}: BoxProps & { align?: "block-start" | "block-end" }) {
  return <div data-slot="input-group-addon" data-align={align} {...props} />
}

export function InputGroupTextarea(props: ComponentProps<"textarea">) {
  return <textarea data-slot="input-group-control" {...props} />
}

export function InputGroupButton({ variant = "ghost", ...props }: ButtonProps) {
  return <Button data-slot="input-group-button" variant={variant} {...props} />
}

export function Item(props: BoxProps) {
  return <div data-slot="item" {...props} />
}

export function ItemContent(props: BoxProps) {
  return <div data-slot="item-content" {...props} />
}

export function ItemTitle({ as: Tag = "div", ...props }: HTMLAttributes<HTMLElement> & { as?: "div" | "h3" }) {
  return <Tag data-slot="item-title" {...props} />
}

export function ItemActions(props: BoxProps) {
  return <div data-slot="item-actions" {...props} />
}
