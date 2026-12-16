import type { Provider } from "../types";

/**
 * Official provider wordless marks, most loaded from one local SVG sprite. Claude stays white
 * inside its orange brand tile in every theme; OpenAI stays white inside its
 * dark tile. OpenRouter uses its official wordless brand glyph.
 */

type LogoProps = { size?: number; className?: string };

function ProviderMark({ size = 16, className, mark, viewBox, fill }: LogoProps & { mark: string; viewBox: string; fill: string }) {
  return (
    <svg className={className} width={size} height={size} viewBox={viewBox} fill={fill} aria-hidden="true" focusable="false">
      <use href={`/provider-marks.svg#${mark}`} />
    </svg>
  );
}

function BrandImage({ size = 16, className, src }: LogoProps & { src: string }) {
  return <img className={className} width={size} height={size} src={src} alt="" aria-hidden="true" draggable={false} />;
}

/** Official Experiential Labs mark from their Apache-2.0 repository
 * (github.com/experientiallabs/experiential, agent/desktop/assets/experiential.svg). */
export function ExperientialLogo({ size = 16, className }: LogoProps) {
  return (
    <svg className={className} width={size} height={size} viewBox="245 242 1700 1700" fill="currentColor" aria-hidden="true" focusable="false">
      <path transform="translate(0 2200) scale(.1 -.1)" d="M17475 19110 c-294 -50 -396 -73 -755 -168 -376 -99 -448 -122 -767 -240 -932 -347 -1693 -776 -2412 -1361 -217 -176 -338 -285 -574 -515 -725 -708 -1207 -1383 -1618 -2267 -130 -280 -169 -376 -284 -706 -201 -571 -292 -920 -391 -1486 -71 -409 -76 -452 -105 -817 -28 -362 -29 -406 -23 -740 8 -504 47 -869 144 -1373 98 -506 198 -867 365 -1319 172 -466 321 -774 598 -1238 289 -484 512 -788 885 -1205 232 -260 325 -354 577 -588 250 -232 353 -320 620 -525 392 -302 656 -474 1082 -705 277 -149 360 -188 715 -336 571 -238 861 -330 1378 -437 206 -42 398 -77 425 -77 93 -1 167 40 216 120 33 54 31 134 -7 202 -65 120 -35 103 -746 411 -356 153 -662 287 -680 296 -18 9 -212 118 -431 241 -570 321 -852 510 -1312 877 l-360 287 -400 416 -400 416 -282 398 c-273 386 -287 408 -447 706 -111 207 -195 379 -256 524 -81 196 -102 259 -211 655 -116 421 -123 449 -156 689 -31 225 -35 279 -40 545 -5 288 -4 302 31 620 34 304 59 464 76 483 3 4 189 50 411 101 547 126 725 186 1213 403 330 147 403 184 700 355 309 179 350 206 621 411 282 213 627 510 801 689 243 250 448 489 710 829 240 312 310 410 485 689 290 458 482 826 675 1287 128 308 160 396 274 764 l129 415 96 495 97 494 44 530 c39 463 43 539 33 605 -13 87 -25 113 -72 158 -75 73 -210 71 -672 -8z m-65 -767 c0 -134 -39 -408 -111 -778 -78 -404 -81 -416 -203 -805 -161 -515 -296 -846 -530 -1301 -148 -286 -185 -349 -407 -685 -203 -306 -286 -420 -481 -664 -282 -352 -537 -628 -827 -897 -191 -177 -258 -231 -639 -511 -417 -306 -431 -315 -693 -458 -379 -206 -760 -368 -1081 -458 -127 -36 -233 -64 -235 -62 -2 2 41 116 96 253 97 243 106 260 388 756 l290 508 382 513 382 513 481 514 c264 283 487 524 495 537 22 32 20 118 -4 150 -38 51 -68 66 -135 66 -35 0 -74 -6 -87 -13 -13 -7 -239 -191 -503 -409 -459 -378 -491 -407 -750 -671 -149 -152 -363 -384 -477 -516 -173 -201 -254 -308 -502 -660 -270 -384 -309 -444 -446 -695 -83 -151 -160 -293 -171 -315 -12 -22 -21 -34 -22 -27 -1 52 72 420 125 628 93 361 309 955 484 1334 255 550 568 1056 964 1558 278 352 524 615 835 890 215 190 263 227 645 491 345 239 454 308 669 427 540 299 1180 564 1773 735 149 42 276 78 283 78 7 1 12 -11 12 -26z M3907 18396 c-54 -15 -97 -51 -134 -114 -50 -85 -28 -185 59 -269 23 -22 231 -126 673 -336 599 -283 658 -314 915 -470 185 -112 383 -244 606 -404 l332 -238 442 -407 442 -407 327 -395 c406 -491 601 -766 845 -1193 157 -275 175 -312 382 -793 l217 -505 134 -500 c133 -496 134 -502 174 -790 56 -407 63 -513 62 -995 0 -548 -22 -789 -114 -1270 -122 -640 -286 -1153 -547 -1704 -126 -266 -160 -326 -392 -701 -306 -495 -441 -677 -774 -1043 -215 -236 -258 -277 -611 -586 -351 -306 -405 -349 -693 -551 -612 -431 -1292 -799 -2024 -1096 -205 -83 -384 -157 -398 -164 -28 -15 -111 -100 -127 -131 -20 -37 -23 -99 -9 -159 12 -51 22 -67 63 -104 102 -93 133 -95 463 -31 377 74 933 237 1302 384 584 232 1065 498 1611 893 266 192 346 257 585 472 556 499 960 957 1365 1546 175 254 243 364 379 610 428 779 718 1619 843 2441 24 164 49 326 55 359 5 33 18 213 27 400 33 661 -9 1220 -142 1887 -58 288 -84 393 -196 773 -122 416 -137 459 -275 795 -211 513 -383 845 -698 1349 -429 686 -787 1124 -1348 1650 -253 236 -337 308 -583 495 -546 414 -1013 676 -1640 919 -301 117 -344 130 -725 230 -390 103 -698 168 -784 166 -22 0 -63 -6 -89 -13z" />
    </svg>
  );
}

/** Official OpenRouter v2 glyph from https://openrouter.ai/brand. */
export function OpenRouterLogo(props: LogoProps) {
  return <ProviderMark {...props} mark="openrouter" viewBox="0 0 401.4 293.7" fill="currentColor" />;
}

/** Official LM Studio color app icon from LM Studio's public brand kit. */
export function LmStudioLogo(props: LogoProps) {
  return <BrandImage {...props} src="/lm-studio-icon.svg" />;
}

export function ClaudeLogo(props: LogoProps) {
  return <ProviderMark {...props} mark="claude" viewBox="0 0 24 24" fill="#fff" />;
}

export function AnthropicLogo(props: LogoProps) {
  return <ProviderMark {...props} mark="anthropic" viewBox="0 0 24 24" fill="currentColor" />;
}

export function ClaudeProviderLogo({ size = 16, className }: LogoProps) {
  return (
    <span className={`claude-logo-choice${className ? ` ${className}` : ""}`} style={{ width: size, height: size }}>
      <ClaudeLogo size={size} className="claude-logo-option" />
      <AnthropicLogo size={size} className="anthropic-logo-option" />
    </span>
  );
}

export function OpenAILogo(props: LogoProps) {
  return <ProviderMark {...props} mark="openai" viewBox="0 0 24 24" fill="#fff" />;
}

/** Compact vector interpretation of the official Codex terminal-cloud mark. */
export function CodexLogo(props: LogoProps) {
  // Keep gradient paint servers in the same SVG document for native WebKit.
  return <BrandImage {...props} src="/codex-icon.svg" />;
}

/** Official Cursor 2D cube mark from Cursor's public brand kit. */
export function CursorLogo(props: LogoProps) {
  return <ProviderMark {...props} mark="cursor" viewBox="0 0 466.73 532.09" fill="currentColor" />;
}

/** Official Cursor 2.5D dark app icon from Cursor's downloadable brand kit. */
export function CursorDarkAppIcon(props: LogoProps) {
  return <BrandImage {...props} src="/cursor-app-icon-dark.png" />;
}

export function CursorProviderLogo({ size = 16, className }: LogoProps) {
  return (
    <span className={`cursor-logo-choice${className ? ` ${className}` : ""}`} style={{ width: size, height: size }}>
      <CursorLogo size={size} className="cursor-cube-logo-option" />
      <CursorDarkAppIcon size={size} className="cursor-dark-logo-option" />
    </span>
  );
}

export function ProviderLogo({ provider, size = 16, className }: LogoProps & { provider: Provider }) {
  if (provider === "lmstudio") return <LmStudioLogo size={size} className={className} />;
  if (provider === "cursor") return <CursorProviderLogo size={size} className={className} />;
  if (provider === "claude") return <ClaudeProviderLogo size={size} className={className} />;
  if (provider === "openrouter") return <OpenRouterLogo size={size} className={className} />;
  if (provider === "openai_custom") return <ExperientialLogo size={size} className={className} />;
  if (provider === "openai") {
    return (
      <span className={`openai-logo-choice${className ? ` ${className}` : ""}`} style={{ width: size, height: size }}>
        <OpenAILogo size={size} className="openai-logo-option" />
        <CodexLogo size={size} className="codex-logo-option" />
      </span>
    );
  }
  return null;
}
