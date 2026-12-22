import type { ReactNode, SVGProps } from 'react';

type IconProps = Omit<SVGProps<SVGSVGElement>, 'children'>;

function Icon({ children, ...props }: IconProps & { children: ReactNode }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width="1em"
      height="1em"
      aria-hidden="true"
      focusable="false"
      {...props}
    >
      {children}
    </svg>
  );
}

export function ChevronLeftIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path
        d="M14.8 4.6 7.4 12l7.4 7.4"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Icon>
  );
}

export function ChevronRightIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path
        d="M9.2 4.6 16.6 12l-7.4 7.4"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Icon>
  );
}

export function ChevronUpIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path
        d="M5.2 14.8 12 7.8l6.8 7"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Icon>
  );
}

export function DotsVerticalIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="12" cy="5" r="1.9" fill="currentColor" />
      <circle cx="12" cy="12" r="1.9" fill="currentColor" />
      <circle cx="12" cy="19" r="1.9" fill="currentColor" />
    </Icon>
  );
}

export function PlayTriangleIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path
        d="M7.9 5.3c0-1.2 1.3-1.9 2.3-1.3l10.1 6.7c.9.6.9 2 0 2.6L10.2 20c-1 .7-2.3 0-2.3-1.3V5.3Z"
        fill="currentColor"
      />
    </Icon>
  );
}

export function StarSolidIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path
        d="M12 2.9c.2 0 .5.1.6.4l2.5 5.1 5.6.8c.7.1.9.9.4 1.4l-4 3.9.9 5.6c.1.7-.6 1.2-1.2.9L12 18.4 6.7 21c-.6.3-1.3-.2-1.2-.9l.9-5.6-4-3.9c-.5-.5-.3-1.3.4-1.4l5.6-.8 2.5-5.1c.1-.3.4-.4.6-.4Z"
        fill="currentColor"
        stroke="currentColor"
        strokeWidth="0.9"
        strokeLinejoin="round"
      />
    </Icon>
  );
}

export function CommentSolidIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M12 3C6.7 3 2.6 6.6 2.6 11.1c0 2.4 1.2 4.5 3.2 6l-.9 3.4c-.2.7.5 1.3 1.2 1l3.8-1.9c.7.1 1.4.2 2.1.2 5.3 0 9.4-3.6 9.4-8.1S17.3 3 12 3Zm-3.5 6.6a1.4 1.4 0 1 0 0 2.8 1.4 1.4 0 0 0 0-2.8Zm3.5 0a1.4 1.4 0 1 0 0 2.8 1.4 1.4 0 0 0 0-2.8Zm3.5 0a1.4 1.4 0 1 0 0 2.8 1.4 1.4 0 0 0 0-2.8Z"
        fill="currentColor"
      />
    </Icon>
  );
}

export function DownloadSolidIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path
        d="M12 2.8c.7 0 1.2.5 1.2 1.2v7.6l2.2-2.2c.5-.5 1.3-.5 1.7 0 .5.5.5 1.3 0 1.7l-4.2 4.2c-.5.5-1.3.5-1.8 0L6.9 11.1c-.5-.5-.5-1.2 0-1.7s1.2-.5 1.7 0l2.2 2.2V4c0-.7.5-1.2 1.2-1.2Z"
        fill="currentColor"
      />
      <path
        d="M4.1 15.1c.6 0 1.1.5 1.1 1.1v1.9c0 .3.2.5.5.5h12.6c.3 0 .5-.2.5-.5v-1.9a1.1 1.1 0 1 1 2.2 0v1.9c0 1.5-1.2 2.7-2.7 2.7H5.7C4.2 20.8 3 19.6 3 18.1v-1.9c0-.6.5-1.1 1.1-1.1Z"
        fill="currentColor"
      />
    </Icon>
  );
}

export function SwapIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path
        d="M4.4 8.6h13.8M15 5.4l3.2 3.2L15 11.8M19.6 15.4H5.8M9 12.2l-3.2 3.2L9 18.6"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.1"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Icon>
  );
}

export function ExpandIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path
        d="M4.8 9.2V5.9c0-.6.5-1.1 1.1-1.1h3.3M14.8 4.8h3.3c.6 0 1.1.5 1.1 1.1v3.3M19.2 14.8v3.3c0 .6-.5 1.1-1.1 1.1h-3.3M9.2 19.2H5.9c-.6 0-1.1-.5-1.1-1.1v-3.3"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Icon>
  );
}

export function BookOpenIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path
        d="M12 6.3C10.3 5 8.1 4.5 5.2 4.7c-.6 0-1 .5-1 1v11.8c0 .6.5 1 1.1 1 2.4-.2 4.5.3 6.1 1.4.3.2.7.2 1 0 1.6-1.1 3.7-1.6 6.1-1.4.6 0 1.1-.4 1.1-1V5.7c0-.5-.4-1-1-1-2.9-.2-5.1.3-6.6 1.6Zm0 0v13"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Icon>
  );
}

export function CloseIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path
        d="M6.6 6.6l10.8 10.8M17.4 6.6 6.6 17.4"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.1"
        strokeLinecap="round"
      />
    </Icon>
  );
}
