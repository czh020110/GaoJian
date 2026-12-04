import type {NextConfig} from 'next';
const config:NextConfig={
 poweredByHeader:false,
 serverExternalPackages:['node:sqlite'],
 experimental:{cpus:1}
};
export default config;
