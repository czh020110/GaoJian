import type {Metadata} from 'next';
import './globals.css';
import './workspace-memory.css';
import 'katex/dist/katex.min.css';
import '@aora-bot/react/styles.css';
export const metadata:Metadata={
 title:'稿间 · 论文协作',
 description:'私有论文工作台 · 中英对照、批注、版本与 LaTeX 联合创作',
 icons:{icon:{url:'/favicon.svg',type:'image/svg+xml',sizes:'any'}},
};
export default function RootLayout({children}:{children:React.ReactNode}){return <html lang="zh-CN"><body>{children}</body></html>;}
