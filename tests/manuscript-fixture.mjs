import { parseManuscript } from '../lib/manuscript.ts';

const source = String.raw`\documentclass{article}
\title[Calibration]{Calibration and Repeatability}
\author{Jane Doe and John Smith}
\begin{document}
\maketitle
\begin{abstract}
This example describes a repeatable experiment. The spread of repeated measurements can be summarized by the root mean square (RMS) \cite{example}.
\end{abstract}

\section{Measurements}
The reference instrument samples a sequence of independent measurements at a known interval. Each value is recorded before the next reading is taken.

The sum of the observations is
\begin{equation}
S=\sum_{i=1}^n x_i \label{eq:total}
\end{equation}
where $x_i$ is the $i$th observation.

\section{Results}
The calibration result is reported independently of the measurement settings.

\begin{table}
\caption{Example measurements}
\begin{tabular}{cc}
Reading & Value \\
A & $1$ \\
B & $2$
\end{tabular}
\end{table}

\begin{figure}
\includegraphics{figures/example.png}
\caption{Example plot}
\end{figure}

\bibliography{references}
\end{document}`;

const bibliography = '@article{example,title={An example measurement protocol},author={Example, A.},year={2024}}';

export function manuscriptFixture() {
  const paper = parseManuscript(source, 'example.tex', bibliography);
  for (const block of paper.blocks) {
    if (block.chapter === 'abstract' && block.type === 'paragraph') {
      block.zh = String.raw`本例介绍一项可重复的实验。多次测量的离散程度可以用均方根表示 \cite{example}。`;
    } else if (block.type === 'math' || block.type === 'table' || block.type === 'figure') {
      block.zh = block.en
        .replace('Example measurements', '示例测量')
        .replace('Example plot', '示例图');
    }
  }
  return paper;
}
