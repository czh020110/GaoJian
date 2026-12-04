"use client";

import { Children, isValidElement, memo, useId, useMemo, type ComponentProps, type ReactElement } from "react";
import Markdown, { type Components, type Options } from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import CopyButton from "./copy-button";

const remarkPlugins: Options["remarkPlugins"] = [remarkGfm, remarkMath];
const rehypePlugins: Options["rehypePlugins"] = [[rehypeKatex, { trust: false, strict: "ignore", throwOnError: false }]];

const components: Components = {
  pre({ node: _node, children, ...props }) {
    const code = Children.toArray(children).find(isValidElement) as ReactElement<ComponentProps<"code">> | undefined;
    const source = typeof code?.props.children === "string" ? code.props.children.replace(/\n$/, "") : "";
    const language = /\blanguage-(\S+)/.exec(code?.props.className || "")?.[1];
    return (
      <div className="agent-code-block">
        <div className="agent-code-header">
          <span>{language || "代码"}</span>
          <CopyButton text={source} label="复制代码" />
        </div>
        <pre {...props}>{children}</pre>
      </div>
    );
  },
  table({ node: _node, ...props }) {
    return <div className="agent-markdown-table" role="region" aria-label="表格" tabIndex={0}><table {...props} /></div>;
  },
  img({ node: _node, ...props }) {
    return <img {...props} loading="lazy" decoding="async" referrerPolicy="no-referrer" />;
  },
};

function AgentMarkdown({ text }: { text: string }) {
  const id = useId();
  const messageComponents = useMemo<Components>(() => ({
    ...components,
    h2({ node: _node, id: headingId, ...props }) {
      return <h2 {...props} id={headingId === "footnote-label" ? "agent-" + id + "-footnote-label" : headingId} />;
    },
    a({ node: _node, href, "aria-describedby": describedBy, ...props }) {
      return <a {...props} href={href}
        aria-describedby={describedBy === "footnote-label" ? "agent-" + id + "-footnote-label" : describedBy}
        target={href && !href.startsWith("#") ? "_blank" : undefined} rel="noopener noreferrer" />;
    },
  }), [id]);
  return (
    <div className="agent-markdown">
      <Markdown
        remarkPlugins={remarkPlugins}
        rehypePlugins={rehypePlugins}
        remarkRehypeOptions={{ clobberPrefix: "agent-" + id + "-", footnoteLabel: "注释" }}
        components={messageComponents}
      >{text}</Markdown>
    </div>
  );
}

export default memo(AgentMarkdown);
