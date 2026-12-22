import React from 'react';

interface TextInputProps extends React.InputHTMLAttributes<HTMLInputElement> {
  label: string;
}

export function TextInput({
  label,
  id,
  type = 'text',
  className = '',
  ...rest
}: TextInputProps) {
  return (
    <div className={`mb-3 ${className}`}>
      {label && (
        <label
          htmlFor={id}
          className="block text-sm font-medium text-sky-800 mb-1"
        >
          {label}
        </label>
      )}
      <input
        type={type}
        id={id}
        className="w-full border border-sky-200 rounded-lg px-3 py-2 text-base bg-white focus:outline-none focus:border-sky-700 focus:ring-1 focus:ring-sky-700 placeholder:text-sky-800 placeholder:opacity-70 transition-colors"
        {...rest}
      />
    </div>
  );
}
