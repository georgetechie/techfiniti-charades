
import React from 'react';

interface AvatarProps {
  seed: string;
  style?: string;
  size?: number;
  className?: string;
}

export const Avatar: React.FC<AvatarProps> = ({ seed, style = 'notionists', size = 48, className = "" }) => {
  // Use a reliable avatar service with dynamic style
  // Fallback to 'notionists' if style is undefined or empty
  const safeStyle = style || 'notionists';
  const src = `https://api.dicebear.com/9.x/${encodeURIComponent(safeStyle)}/svg?seed=${encodeURIComponent(seed)}&backgroundColor=b6e3f4,c0aede,d1d4f9`;

  return (
    <div 
      className={`rounded-full overflow-hidden border-2 border-white/20 shadow-lg bg-gray-700 ${className}`}
      style={{ width: size, height: size }}
    >
      {/* Key forces React to re-mount the image element when src changes, preventing stale images */}
      <img key={src} src={src} alt="Avatar" className="w-full h-full object-cover" />
    </div>
  );
};
